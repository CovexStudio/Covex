// vite-plugin-drop-external-css-imports.js
//
// Strips `@import` rules that point at a THIRD-PARTY origin out of the emitted CSS.
//
// WHY THIS EXISTS. @measured/puck ships `dist/index.css` beginning with
//
//     @import "https://rsms.me/inter/inter.css";
//
// so the Covenant Studio surface inherited a runtime dependency on a host nobody here operates.
// Scope it precisely, because the first version of this comment overstated it: the dependency's
// stylesheet rides the CovenantStudio-* chunk, which is the EDITOR (pages/CovenantStudio.jsx
// imports `Puck`). A PUBLISHED covenant page imports only `Render` via lib/PuckSurface.jsx and
// loads puckConfig-*.css instead. Measured on a real live page carrying a custom UI: the Studio
// chunk is absent and the font host is never contacted. So this hit creators while they were
// building a page, not everyone who visited one.
// It is still worth deleting rather than allowing. It is a third-party surface on the money-path
// product, whoever serves that file can restyle the page a creator is building, and it is
// redundant: frontend/index.html already loads that typeface from the font host the site's own
// policy allows, so the imported copy buys nothing.
//
// It also blocked the content-security-policy work. Confirmed against the live site on
// 2026-09-04 by listening for securitypolicyviolation while the report-only policy was
// deployed: `https://rsms.me/inter/inter.css` violates style-src-elem. Widening style-src to
// admit the origin would have been the easy fix and the wrong one, because it hands a third
// party the right to inject CSS. Removing the import is strictly better: no policy widening,
// no third-party fetch, no visual change.
//
// SAME-ORIGIN AND PROTOCOL-RELATIVE-FREE IMPORTS ARE LEFT ALONE. Only absolute http(s) and
// protocol-relative (`//host/...`) imports are removed, because only those leave the origin.
//
// This plugin must not be allowed to rot into a no-op if the dependency changes shape. It
// reports what it removed, and `scripts/check-csp-origins.mjs` independently asserts that no
// external @import survives into dist, so a silent stop-matching is caught by a gate rather
// than by a visitor.

const EXTERNAL_IMPORT = /@import\s+(?:url\(\s*)?["']?((?:https?:)?\/\/[^"')\s;]+)["']?\s*\)?\s*;/gi;

// STRIP AT `transform`, NOT AT `generateBundle`. The first version of this plugin rewrote the
// emitted asset in generateBundle, which worked and was still wrong: an emitted CSS asset's
// file name is the content hash computed BEFORE that hook, so the bundle shipped changed bytes
// under an unchanged, supposedly content-addressed name (`CovenantStudio-Dy4GrHqV.css` was
// byte-identical in name and different in content across the two builds). Assets are served
// with a long immutable cache lifetime precisely because the name is meant to change when the
// bytes do, so a cache anywhere in the path could keep handing out the old file forever.
// Transforming the source instead means the hash is computed on what actually ships.
export function dropExternalCssImports() {
  const removed = [];
  return {
    name: 'covex-drop-external-css-imports',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      if (!/\.css(\?|$)/.test(id)) return null;
      const after = code.replace(EXTERNAL_IMPORT, (_match, url) => {
        removed.push({ fileName: id, url });
        return '';
      });
      return after === code ? null : { code: after, map: null };
    },
    closeBundle() {
      if (removed.length === 0) {
        // Not a failure: a future dependency version may simply stop doing this. It is worth
        // saying out loud, because "removed nothing" and "there was nothing to remove" look
        // identical in a silent build, and the first one is a bug.
        console.log('[covex] external css @import scan: nothing to remove (no third-party @import in the bundle)');
        return;
      }
      for (const r of removed) {
        console.log(`[covex] removed third-party css @import ${r.url} from ${r.fileName}`);
      }
    },
  };
}
