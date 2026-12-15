// spinnerVariants: the cva class map for ui/Spinner, extracted so Spinner.jsx
// only exports components (react-refresh/only-export-components). Same
// variants, same classes - see Spinner.jsx for the design rationale.
import { cva } from 'class-variance-authority';

export const spinnerVariants = cva(
  'inline-block rounded-full border-solid animate-spin shrink-0',
  {
    variants: {
      variant: {
        // brand teal #49EACB on transparent. Default for page / section loaders.
        brand:   'border-[#49EACB]/30 border-t-[#49EACB]',
        // Black ring on a teal button (light-mode default buttons are teal+black).
        inverse: 'border-black/30 border-t-black',
        // White ring on a dark button.
        white:   'border-white/30 border-t-white',
        // Inherits text color  use inside an icon slot next to text.
        mono:    'border-current/30 border-t-current opacity-80',
      },
      size: {
        xs: 'w-3  h-3  border-2',
        sm: 'w-4  h-4  border-2',
        md: 'w-5  h-5  border-2',
        lg: 'w-8  h-8  border-2',
        xl: 'w-10 h-10 border-2',
      },
    },
    defaultVariants: { variant: 'brand', size: 'md' },
  }
);
