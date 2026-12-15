// Spinner.jsx - reusable Covex spinner primitive.
//
// A single, consistent loading spinner so every async action across the app
// looks the same: a thin two-tone ring that rotates on the brand axis. Built
// from the `animate-spin` Tailwind class (which respects prefers-reduced-motion
// the same way every other CSS animation in the app does, via the global
// reduced-motion override in index.css).
//
// Variants are intent-based, not color-coded by hand at the callsite:
//   - brand  (default) brand teal on transparent  for page/section loaders
//   - inverse                  black ring on the brand teal/black button surface
//   - white                    white ring  for dark-button surfaces
//   - mono                     uses currentColor   for inline-with-text spinners
//
// Sizes map to the four heights already in the codebase (xs/sm/md/lg = 12/16/20/32 px).
//
// A11y: `role="status"` + `aria-label` so a spinner alone communicates a busy
// state. When a parent already declares `aria-busy`/`aria-label`, pass
// `aria-hidden` so the SR only hears the parent's announcement once.

import * as React from 'react';
import { cn } from '@/lib/utils';
// The cva variant map lives in spinnerVariants.js so this file only exports
// components (react-refresh/only-export-components).
import { spinnerVariants } from './spinnerVariants';

const Spinner = React.forwardRef(function Spinner(
  { className, variant, size, label = 'Loading', ...props },
  ref
) {
  return (
    <span
      ref={ref}
      role="status"
      aria-label={label}
      className={cn(spinnerVariants({ variant, size }), className)}
      {...props}
    />
  );
});

export { Spinner };
export default Spinner;
