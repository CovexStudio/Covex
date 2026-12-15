// Button.jsx - premium, reusable Covex button primitive.
//
// An API-compatible superset of the legacy ui/Button.tsx: every existing variant
// and size still resolves identically, so current call sites keep working. It adds
// premium variants (kaspa, gold, glass, danger) and a `shimmer` convenience prop
// that layers the .btn-shimmer sweep. Brand: Kaspa teal #49EACB + gold #E8AF34.
// Future cycles can adopt this without touching today's screens.

import * as React from 'react';
import { cn } from '@/lib/utils';
// The cva variant map lives in buttonVariants.js so this file only exports
// components (react-refresh/only-export-components).
import { buttonVariants } from './buttonVariants';

const Button = React.forwardRef(function Button(
  { className, variant, size, shimmer = false, asChild = false, type, children, ...props },
  ref
) {
  const classes = cn(buttonVariants({ variant, size }), shimmer && 'btn-shimmer', className);

  if (asChild) {
    // Radix-style slot: clone the single child so consumers can wrap a Link/anchor
    // without losing focus-visible, active:scale, and press semantics.
    const child = React.Children.only(children);
    return React.cloneElement(child, {
      ref,
      ...props,
      className: cn(child.props.className, classes),
    });
  }

  return (
    <button
      ref={ref}
      type={type ?? 'button'}
      className={classes}
      {...props}
    >
      {children}
    </button>
  );
});

export { Button };
export default Button;
