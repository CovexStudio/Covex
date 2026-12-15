import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Regression guard: CovenantPreview contained a `{false && ...}` widgets block
// that called renderWidgetPreview(), a function that is not defined or
// imported anywhere (the VisualDesigner feature was removed). The block never
// rendered, but re-enabling the gate would throw a ReferenceError at render
// time. This test encodes: renderWidgetPreview must not be referenced in the
// component source unless it is actually defined or imported.

const src = readFileSync(
  fileURLToPath(new URL('../CovenantPreview.jsx', import.meta.url)),
  'utf8'
);

describe('CovenantPreview dead widget block', () => {
  it('does not reference renderWidgetPreview without defining or importing it', () => {
    const referenced = /\brenderWidgetPreview\b/.test(src);
    // A real definition: function/const/let/var declaration, or a top-level
    // import statement (line-anchored so prose mentioning "import" in
    // comments cannot satisfy the check).
    const defined =
      /(?:function\s+renderWidgetPreview\b|(?:const|let|var)\s+renderWidgetPreview\b)/.test(src) ||
      /^import\s[^;]*\brenderWidgetPreview\b/m.test(src);
    // Either the identifier is absent entirely, or it resolves to a real
    // definition/import. A reference with no definition is a latent crash.
    expect(referenced && !defined).toBe(false);
  });
});
