// buttonVariants: the cva class map for ui/Button, extracted so Button.jsx only
// exports components (react-refresh/only-export-components). Same variants,
// same classes - see Button.jsx for the design rationale.
import { cva } from 'class-variance-authority';

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-2xl text-sm font-semibold transition-[transform,box-shadow,background-color,border-color,color] duration-[160ms] ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#49EACB] focus-visible:ring-offset-2 focus-visible:ring-offset-[#05050A] light:focus-visible:ring-offset-white disabled:pointer-events-none disabled:opacity-50 aria-busy:cursor-progress',
  {
    variants: {
      variant: {
        // Legacy-compatible variants (keep names + behavior stable). Every hover shadow is the
        // neutral --shadow-ambient token: the per-variant coloured hover halos (teal, gold, red)
        // were removed by owner decision (2026-09-06).
        // btn-kaspa-primary is the light-mode hook: .light .btn-kaspa-primary
        // (index.css) paints the same mint-on-black fill dark uses, on ANY tag,
        // so asChild anchors match real buttons in both themes.
        default:
          'btn-kaspa-primary bg-[#49EACB] text-black hover:bg-[#3cd8b6] hover:shadow-ambient',
        destructive: 'bg-red-500 text-white hover:bg-red-600 light:bg-red-600',
        outline:
          'border border-white/40 bg-transparent text-white hover:bg-white/5 hover:border-white/65 light:border-slate-300 light:text-slate-700 light:hover:bg-slate-100',
        secondary:
          'border border-white/40 bg-white/10 text-white hover:bg-white/20 hover:border-white/65 light:bg-slate-100 light:text-slate-900 light:hover:bg-slate-200',
        ghost: 'text-white hover:bg-white/10 light:hover:bg-slate-100 light:text-slate-700',
        link: 'text-[#49EACB] underline-offset-4 hover:underline light:text-[#0f766e]',
        // Premium additions.
        kaspa:
          'btn-kaspa-primary bg-[#49EACB] text-black hover:bg-[#3cd8b6] hover:shadow-ambient',
        gold:
          'bg-[#E8AF34] text-black hover:brightness-110 hover:shadow-ambient light:bg-[#b8860b] light:text-white light:hover:bg-[#9a6f08]',
        // btn-glass-secondary is the LIGHT hook (index.css), the mirror of
        // btn-kaspa-primary for the primary CTA: without it the white-alpha fill
        // resolved to the deepest recess surface and the border to a near-invisible
        // hairline, so the secondary CTA read as a flat grey slab on white.
        glass:
          'btn-glass-secondary border border-white/40 bg-[#1a2030] text-white hover:bg-[#222838] hover:border-white/65',
        danger:
          'bg-red-500/90 text-white hover:bg-red-500 hover:shadow-ambient light:bg-red-600 light:!text-white light:hover:bg-red-700',
      },
      size: {
        default: 'h-11 px-5 py-2',
        sm: 'h-11 px-4 text-xs',
        lg: 'h-12 px-8 text-base',
        xl: 'h-14 px-9 text-lg',
        icon: 'h-11 w-11',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  }
);
