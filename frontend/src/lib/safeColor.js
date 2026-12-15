// SAFE_COLOR: creator-supplied color strings flow straight into inline `style`
// (and into template-literal gradients / box-shadows), so they are a CSS-injection
// surface. We accept ONLY a strict shape: #hex (3-8 digits), rgb()/rgba(),
// hsl()/hsla(), or a small fixed named-color allowlist. Anything containing
// url(), expression(), javascript:, a semicolon, a comment, or stray braces/
// parens is rejected and falls back to the brand teal.
// Extracted from puckConfig.jsx into its own module (shared by puckConfig,
// puckFields, puckBlocks, and CovenantStudio) - this also breaks the old
// puckConfig <-> puckFields import cycle.
const NAMED_COLORS = new Set([
  'transparent', 'currentcolor', 'inherit',
  'black', 'white', 'red', 'green', 'blue', 'yellow', 'orange', 'purple',
  'pink', 'teal', 'cyan', 'magenta', 'gray', 'grey', 'gold', 'silver',
  'lime', 'navy', 'maroon', 'olive', 'aqua', 'fuchsia', 'indigo', 'violet',
  'crimson', 'salmon', 'coral', 'tomato', 'turquoise', 'slateblue', 'skyblue',
]);
const COLOR_RE = /^#[0-9a-fA-F]{3,8}$|^rgba?\(\s*[\d.,\s%/]+\)$|^hsla?\(\s*[\d.,\s%/deg]+\)$/;
const FALLBACK_COLOR = '#49EACB';
export const SAFE_COLOR = (c, fallback = FALLBACK_COLOR) => {
  const v = typeof c === 'string' ? c.trim() : '';
  if (!v) return fallback;
  if (/[;{}<>\\]|url\(|expression|javascript:|\/\*|\*\//i.test(v)) return fallback;
  if (COLOR_RE.test(v)) return v;
  if (NAMED_COLORS.has(v.toLowerCase())) return v;
  return fallback;
};
