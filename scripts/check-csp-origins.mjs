#!/usr/bin/env node
// check-csp-origins.mjs - every external origin the BUILT bundle can reach is either permitted
// by the content-security-policy or explicitly declared as navigation-only.
//
// WHY THIS EXISTS. On 2026-09-04 the full policy had been sitting in Report-Only for a soak
// period, and the case for promoting it to enforcing rested on "zero violations observed across
// 20 routes". That evidence was worth less than it looked, for two compounding reasons:
//
//   1. The report-only policy names no report-uri and no report-to group. (The Report-To header
//      on this site belongs to the edge provider's network-error logging, which is a different
//      mechanism.) Nothing anywhere collects a violation. So the soak could never accumulate
//      evidence however long it ran; "zero violations" only ever meant "zero in the handful of
//      sessions somebody drove by hand".
//   2. Driving routes exercises the paths a person thinks to click. It does not exercise the
//      fallback that only fires when the primary is down.
//
// Enumerating the bundle instead found five real violations in minutes, each confirmed against
// the live site by listening for securitypolicyviolation while the report-only policy was
// deployed:
//
// wss://api.kaspa.org/borsh connect-src in-browser recovery path, PRIMARY node
// wss://kas.fyi/borsh connect-src in-browser recovery path, fallback node
// https://rsms.me/inter/inter.css style-src-elem Covenant Studio stylesheet
// https://www.youtube-nocookie.com frame-src creator video embeds
// https://player.vimeo.com frame-src creator video embeds
//
// The first two are the sharp ones. `connect-src` listed `https://api.kaspa.org`, and a
// reasonable reading of the spec's scheme matching says an https source also covers wss on the
// same host. The browser disagrees: BOTH websocket URLs are reported. Promoting the policy
// would have severed the whole "Covex is down" path, the one that assembles and broadcasts a
// spend with no Covex infrastructure in the loop, and it would have done it silently, because
// that path only runs when something else has already failed. An assumption about scheme
// matching is exactly the kind of thing that should be settled by a gate rather than by
// reasoning, which is what this file is for.
//
// HOW IT GRADES. Every external origin in the built bundle must be accounted for as exactly one
// of:
//   * permitted    - the origin appears in the policy, so the browser may load it;
//   * navigation   - it is only ever a link a person clicks, or an identifier that is never
//                    fetched (an XML namespace, a library's homepage inside a dependency's
//                    error string). Top-level navigation is not governed by the directives here.
// An origin in neither is RED. That is deliberately blunt: the gate does not try to infer from a
// string whether a URL is a fetch, a frame or an anchor, because it cannot, and a gate that
// guesses is a gate that lies. It forces a person to classify the origin once, in the ledger
// below, with a reason.
//
// FONTS ARE SAME-ORIGIN SINCE 2026-09-07. The brand faces are served out of frontend/public/fonts
// and declared by frontend/src/fonts.css, and deploy/security-headers.mjs names no font provider
// in style-src or font-src any more. So a font provider's origin turning up in the bundle again
// (a re-added stylesheet link in index.html, a dependency's @import the plugin stopped catching)
// is exactly the case this gate exists for: it is neither permitted nor navigation-only, and it
// must go red rather than be admitted back by widening a directive.
//
// Exit codes: 0 pass; 1 an origin is unaccounted for; 2 could not verify.
//
// Usage: node scripts/check-csp-origins.mjs [--dist DIR] [--conf FILE]
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const args = process.argv.slice(2);
const argOf = (f, d) => { const i = args.indexOf(f); return i >= 0 && args[i + 1] ? args[i + 1] : d; };

const DIST = argOf('--dist', path.join(ROOT, 'frontend', 'dist'));
const CONF = argOf('--conf', path.join(ROOT, 'deploy', 'nginx-covex-site.conf'));

// The site's own origins. 'self' covers these.
const SELF = new Set(['https://covex.studio', 'https://api.covex.studio']);

// Origins that are never a subresource. Each entry states why, because the reason is the whole
// value of the entry: a wrong classification here is how a real fetch gets waved through.
const NAVIGATION_ONLY = new Map(Object.entries({
  'https://chromewebstore.google.com': 'where the wallet-extension install link points',
  'https://kasware.xyz': 'wallet vendor link in the connect roster',
  'https://kaspium.io': 'wallet vendor link in the connect roster',
  'https://kaspire.kaslab.space': 'wallet vendor link in the connect roster',
  'https://x.com': 'Covex social link in the footer, opened by the visitor',
  'https://web.dev': 'cross-origin isolation documentation in the ONNX Runtime console warning',
  'https://foo.com': '@jridgewell/resolve-uri dummy parse base for relative paths, discarded before use',
  'https://kaspa.stream': 'explorer navigation only (shared wallet/core/explorer helpers never fetch)',
  'https://kaspa.org': 'link to the public project site',
  'https://docs.kaspa.org': 'Kaspa builder docs linked from the Kaspa primer. The page only navigates there.',
  'https://www.kaspalytics.com': 'Crescendo parameter notes linked from the Kaspa primer. The page only navigates there.',
  'https://www.cointribune.com': 'a dated article linked from the Kaspa primer. The page only navigates there.',
  'https://kaspaexplained.com': 'external explainer link',
  'https://research.kas.pa': 'external research link',
  'https://eprint.iacr.org': 'the GHOSTDAG / DAGKNIGHT paper citations on the Kaspa explainer pages',
  'https://github.com': 'source and issue links',
  'https://twitter.com': 'social link',
  'https://medium.com': 'article link',
  'https://discord.gg': 'community link',
  'https://www.w3.org': 'XML/SVG namespace identifier, never fetched',
  'https://schema.org': 'JSON-LD vocabulary identifier, never fetched',
  'https://json-schema.org': 'JSON Schema dialect identifier, never fetched',
  'https://react.dev': "homepage string inside a dependency's error messages",
  'https://reactrouter.com': "homepage string inside a dependency's error messages",
  'https://rolldown.rs': "homepage string inside a dependency's error messages",
  'https://tailwindcss.com': "homepage string inside a dependency's error messages",
  'https://www.puckeditor.com': "homepage string inside a dependency's error messages",
  'https://peggyjs.org': 'upstream project URL in bundled chess library comments, never fetched',
  'https://www.chessclub.com': 'PGN specification URL in bundled chess library comments, never fetched',
  'https://api.dotk.name': 'default directory string inside @dotk/sdk; the names hall fetches same-origin /api/dotk',
  'https://api-tn10.dotk.name': 'testnet directory string inside @dotk/sdk; this product never uses it',
  'https://dotk.name': 'product URL inside @dotk/sdk comments; the names hall does not iframe or fetch it',
}));

const die = (code, lines) => { for (const l of [].concat(lines)) console.error(l); process.exit(code); };

if (!existsSync(DIST)) {
  die(2, [
    `CANNOT VERIFY: no built frontend at ${DIST}.`,
    '  This gate grades what nginx actually serves, so it needs a build. Run `npm run build` in',
    '  frontend/ first. Grading source would miss anything a dependency contributes, which is',
    '  precisely where the third-party font import came from.',
  ]);
}
if (!existsSync(CONF)) die(2, `CANNOT VERIFY: nginx config missing: ${CONF}`);

const conf = readFileSync(CONF, 'utf8');

// Collect every file the browser could load, at any depth under dist.
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? walk(p) : [p];
});
const graded = walk(DIST).filter((f) => /\.(html|js|mjs|css)$/i.test(f));
if (graded.length === 0) {
  die(2, `CANNOT VERIFY: ${DIST} holds no html/js/css, so this graded nothing`);
}

let corpus = '';
for (const f of graded) corpus += readFileSync(f, 'utf8') + '\n';

// A surviving third-party @import means vite-plugin-drop-external-css-imports has stopped
// matching. That plugin is the reason style-src does not have to admit a third-party origin, so
// if it silently stops working the policy quietly becomes wrong again.
const survivingImport = corpus.match(/@import\s+(?:url\(\s*)?["']?(?:https?:)?\/\/[^"')\s;]+/i);
if (survivingImport) {
  die(1, [
    'CSP ORIGIN GATE RED: a third-party CSS @import survived into the build.',
    `    ${survivingImport[0].slice(0, 120)}`,
    '  frontend/vite-plugin-drop-external-css-imports.js exists to remove these and has stopped',
    '  matching. Either fix the plugin or admit the origin to style-src and font-src knowingly.',
  ]);
}

const found = new Set(
  (corpus.match(/(?:https?|wss?):\/\/[a-zA-Z0-9._-]+\.[a-zA-Z]{2,}/g) || [])
    .map((u) => u.replace(/^http:\/\//, 'https://').replace(/^ws:\/\//, 'wss://')),
);

// Every source expression the policy names, from every policy in the file (enforcing and
// report-only alike): promotion is exactly the act of copying one into the other, so an origin
// permitted by either is accounted for.
const policySources = new Set();
for (const m of conf.matchAll(/add_header\s+Content-Security-Policy(?:-Report-Only)?\s+"([^"]*)"/g)) {
  for (const tok of m[1].split(/[\s;]+/)) {
    if (/^(?:https?|wss?):\/\//.test(tok)) {
      policySources.add(tok.replace(/^http:\/\//, 'https://').replace(/^ws:\/\//, 'wss://'));
    }
  }
}

const unaccounted = [];
for (const origin of [...found].sort()) {
  if (SELF.has(origin)) continue;
  if (NAVIGATION_ONLY.has(origin)) continue;
  if (policySources.has(origin)) continue;
  unaccounted.push(origin);
}

if (unaccounted.length) {
  die(1, [
    'CSP ORIGIN GATE RED: the built bundle references origins the policy does not permit and',
    'nothing has declared navigation-only.',
    ...unaccounted.map((o) => `    ${o}`),
    '',
    '  Decide which each one is, and say so where it belongs:',
    '    * the browser loads it (fetch, websocket, frame, font, style, image, worker)',
    `        -> add it to the right directive in ${path.relative(ROOT, CONF)}, in EVERY policy`,
    '           in that file (each location block repeats its own headers; a header set only at',
    '           server level reaches no location that declares one of its own).',
    '    * it is only ever a link somebody clicks, or an identifier never fetched',
    '        -> add it to NAVIGATION_ONLY in this file, WITH the reason.',
    '',
    '  Do not widen a directive to make this pass without knowing which of the two it is. A',
    '  websocket needs its wss:// origin listed even when the https:// origin of the same host',
    '  already is: the browser does not treat one as covering the other.',
  ]);
}

// ---------------------------------------------------------------------------------------------
// A Report-Only policy with no sink is not collecting anything, and somebody WILL read a quiet
// soak as evidence. That is the exact mistake this gate was written after, so the gate says so
// out loud on every run rather than leaving it to be rediscovered.
//
// This is deliberately NOT fatal. Whether to stand up a violation-collecting endpoint is a real
// decision with real costs (an unauthenticated write path, and reports from the public are mostly
// browser-extension noise), and a gate should not force that decision by refusing to pass. What
// it can do is make sure nobody mistakes silence for a clean bill of health.
const reportOnlyPolicies = [...conf.matchAll(/add_header\s+Content-Security-Policy-Report-Only\s+"([^"]*)"/g)].map((m) => m[1]);
const sinkless = reportOnlyPolicies.filter((p) => !/\breport-uri\b|\breport-to\b/i.test(p));

const stale = [...NAVIGATION_ONLY.keys()].filter((o) => !found.has(o));

console.log(`OK: ${found.size} external origin(s) in the built bundle, every one accounted for.`);
console.log(`    permitted by the policy: ${[...found].filter((o) => policySources.has(o)).sort().join(', ') || '(none)'}`);
console.log(`    declared navigation-only: ${[...found].filter((o) => NAVIGATION_ONLY.has(o)).length}`);
console.log('OK: no third-party CSS @import survived into the build.');
if (sinkless.length) {
  console.log('');
  console.log(`NOTE: ${sinkless.length} of ${reportOnlyPolicies.length} Report-Only policies name no report-uri and no`);
  console.log('      report-to group, so NOTHING collects the violations they generate. A quiet soak is');
  console.log('      therefore not evidence that the policy is safe to enforce; it only means nobody was');
  console.log('      collecting. (An edge provider Report-To header is network-error logging, not this.)');
  console.log('      To get real evidence: drive the live site and listen for securitypolicyviolation');
  console.log('      events, and rely on this gate for the origins a build can be scanned for.');
}
if (stale.length) {
  console.log('note: NAVIGATION_ONLY entries no longer present in the bundle (harmless, but they');
  console.log('      rot into noise and make the ledger less trustworthy - prune when convenient):');
  for (const o of stale) console.log(`      ${o}`);
}
process.exit(0);
