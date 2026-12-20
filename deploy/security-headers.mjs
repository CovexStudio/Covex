// security-headers.mjs - THE source of the security headers the site serves, in one place.
//
// The site config repeats its header set in every location that sets any header, because nginx
// discards the server-level set the moment a location declares one of its own (the site config
// calls this footgun 1). The staging config repeats the same set again. Fourteen hand-maintained
// copies of one list drift, and the drift is silent: a page missing a header looks exactly like a
// page with one. So the list lives here, once; deploy/render-security-headers.mjs writes it into
// every managed block of both configs (`--write`), and scripts/check-security-headers-parity.sh
// fails the gate when a config no longer matches what this file would write.
//
// WHAT IS MANAGED. The seven header names in MANAGED_HEADERS, and only those. A block that sets
// any header is a managed block and receives the whole set; headers outside that list
// (Cache-Control, X-Robots-Tag, Content-Type) are the block's own business and are left where
// they are. The API host's config is not managed here: it is a different server with its own
// choices (HSTS preload, X-Frame-Options DENY) and is not installed by the deployer that installs
// these two.
//
// VARIANTS. Four:
// site the app: every route the router serves, and everything else under `location /`;
//   embed  the /embed/ carve-out, which other sites are meant to frame (frame-ancestors *, and
//          no X-Frame-Options, because that header cannot say "any ancestor");
// tools the static pages under /tools/: the offline cold-recovery signer and the DAA
//          converter. Plain HTML outside the SPA with inline scripts of their own, WebAssembly
// compiled on load and a blob: module import, none of which belongs in the app's policy.
//   creator the sandbox-only creator document runner. It permits inline creator code inside an
//          opaque-origin iframe while denying network fetches, forms, popups, storage access,
//          parent-origin access, and top navigation. The parent app keeps its strict site policy.
//
// EVERY VALUE IN THE REPORT-ONLY POLICY TRACES TO A MEASURED LINE. The measurement is
// docs/security/asset-graph.local.json (phase 0 of the CSP track, regenerated and drift-gated on
// every land); scripts/check-csp-traces-measurement.mjs fails the gate if a policy value has no
// measured line behind it OR a measured origin has no directive, in both directions. Nothing here
// is allowed "just in case". The hashes below are the sha256 of the executable inline scripts
// and the inline style elements the measurement recorded on the shell and on the tool pages;
// scripts/check-csp-inline-hashes.mjs recomputes them from the built html on every land.
//
// PHASE HISTORY (see docs/security/csp-phase-*-report.md).
//   phase 1  this file, the renderer and the parity gate; Permissions-Policy and X-Frame-Options
//            added; the policies carried over from the config as it stood.
//   phase 2  the report-only twin derived from the phase 0 measurement, the `tools` variant, and
//            the two page fixes that removed the only unhashable inline handlers.
//   phase 3  the violation sink (backend/src/csp_report.rs) and the report-uri/report-to naming
//            it, so a report-only policy collects something instead of nothing.
//   ENFORCEMENT IS LIVE. A parallel track promoted the policy on 2026-09-06 while this one was
//   in flight, and it is kept here byte for byte for the site and embed variants. It shipped
//   without the tools variant, which broke both static tool pages in production; the fix is
//   below and is the reason this file's enforced policy is not simply the old four directives.
//
// Plain.mjs: the renderer, the gates, the measurement and the browser smoke test all read it.

/** The header names this file owns, in the order they are written. */
export const MANAGED_HEADERS = Object.freeze([
  'Strict-Transport-Security',
  'X-Content-Type-Options',
  'X-Frame-Options',
  'Referrer-Policy',
  'Permissions-Policy',
  'Reporting-Endpoints',
  'Content-Security-Policy',
  'Content-Security-Policy-Report-Only',
]);

/* Where the browser posts a violation report. Same origin, proxied to the backend's sink
   (backend/src/csp_report.rs) like every other /api/ path. Named twice in each report-only
   policy, once per generation of browsers: `report-uri` with the path, and `report-to` with the
   group this header declares. A report-only policy with no sink collects nothing; this is the
   sink phase 3 of the CSP track collects into. */
export const REPORT_PATH = '/api/csp-report';
export const REPORT_GROUP = 'csp';
export const REPORTING_ENDPOINTS = `${REPORT_GROUP}="${REPORT_PATH}"`;

/* No `preload`. Submitting to the preload list is effectively irreversible and is an owner
   decision, never a default (the prompt that drives this track says exactly that, and the
   parity gate would notice the word appearing). */
export const STRICT_TRANSPORT_SECURITY = 'max-age=63072000; includeSubDomains';

export const X_CONTENT_TYPE_OPTIONS = 'nosniff';

export const REFERRER_POLICY = 'no-referrer';

/* Every feature named here has ZERO uses in the shipped frontend, measured on 2026-09-05 by
   searching the sources for the API each feature gates (getUserMedia, geolocation, the
   Payment Request API, WebAuthn, USB, serial, Bluetooth, HID, MIDI, XR, wake lock, idle
   detection, device motion and orientation sensors, display capture). The header does not
   defend the site's own code; it limits what injected or embedded code could reach if it ever
   ran here. Clipboard writing IS used (copy buttons on sixteen surfaces) and is deliberately
   NOT listed: its default allowlist is the page's own origin, which is what the site needs.
   `()` denies a feature to every origin, this one included. Unknown names are ignored by
   browsers per specification, so a feature an engine has not shipped costs nothing to name. */
export const PERMISSIONS_POLICY = [
  'accelerometer=()',
  'bluetooth=()',
  'camera=()',
  'display-capture=()',
  'geolocation=()',
  'gyroscope=()',
  'hid=()',
  'idle-detection=()',
  'magnetometer=()',
  'microphone=()',
  'midi=()',
  'payment=()',
  'publickey-credentials-get=()',
  'screen-wake-lock=()',
  'serial=()',
  'usb=()',
  'xr-spatial-tracking=()',
].join(', ');

/* The executable inline scripts of the app shell (frontend/index.html): the theme bootstrap
   and the error collector, in document order. The shell's third script block is JSON-LD, a data
   block the browser never executes, and carries no hash on purpose. */
export const SHELL_SCRIPT_HASHES = Object.freeze([
  'sha256-AJhV00vQwZ6fc3fUaHbn2ESrbg0vDroNPSY8w7kZl1I=',
  'sha256-RdDRELvZ2LHjk4MOfR/otH+BYXbohckpEnsgWrh4Goc=',
]);

/* The inline <style> elements measured on app pages: the shell's error display rules, and the
   one static rule the covenant page emits to hide the build-steps rail
   (`[role="navigation"][aria-label="Covenant build steps"]{display:none!important}`). Both
   are constant strings, so both hash. A component that emits a style whose text depends on
   data cannot be hashed and must not be added here; it needs the CSSOM instead. */
export const SHELL_STYLE_HASHES = Object.freeze([
  'sha256-ltBhnaDk8W2JUSTEK/LyoV16pOw0RDUyxAo0Y2Pe5UY=',
  'sha256-4uqRt0RU3tWyFjSkRAxVMC3OPYMY/s0wKBUpNxJNAco=',
]);

/* The tool pages: the cold-recovery signer's module script (the embedded signer glue) and its
   historical and December 20 classic scripts, then the DAA converter and the standalone project recovery tool.
   The last hash permits the download instructions on HTTPS. Only a top-level
   local file can open the project form. The signer's third block is a text/plain
   data carrier for the WebAssembly bytes and is never executed. These move when the vendored
   signer glue moves; the hash gate says so on the land that moves them. */
export const TOOL_SCRIPT_HASHES = Object.freeze([
  'sha256-x/YJt6gTToqXp8xHzA5UhcFokh87xyt0+WcReGUcO6Q=',
  'sha256-tXXenAukvAPt8Q8ZRkRsnAyMx7APFGfn9oj+udk/Puk=',
  'sha256-cui0SPSH+37YmR4d1UqR3bbVf/Rq2QCGAULsvt9rJL8=',
  'sha256-FXc3xAOeaMBZEf4YWUq9zb2EGUbmmDmVwL+b88O3Js8=',
  'sha256-sNWdLxWIXNGkhUKrzvgiKWRWSPIDtavZwv4vpJV6SVM=',
]);

/* The tool pages' inline <style> elements: the signer's, the DAA converter's, the signer's
   landing page's. */
export const TOOL_STYLE_HASHES = Object.freeze([
  'sha256-XFGbIQXdI+ELN1/rAbzYZHN0SJcqMJEUdKNUpKiPGXY=',
  'sha256-9p70SgfD3s+67vFl/0kXV6POTzVRj1XzVolyWzQxm3Y=',
  'sha256-2DS/MV8GyqFEGJtU1NyjxUtsO7PvKkAlIFgMftHiRsY=',
  'sha256-E/c8OyHMSxTQ2Ft26ct87GAxX8047jkxqgGvVbOsUCQ=',
]);

/* The third parties a visitor's browser may contact, each with the reason it is here. The owner
   decision of 2026-09-06 moved every PAGE-LOAD contact behind the site's own API, and the one
   of 2026-09-08 finished the job for the backdrop: the chain reads, the broadcast and the live
   DAG view are all same-origin now, the DAG through an edge relay (deploy/dag-relay.mjs), so
   frame-src is 'self' and no visualizer host appears in this file at all. The origins below
   stay in the policy for the two cases that remain: a FALLBACK the browser takes only when this
   site's API cannot answer (the chain host), and a USER ACTION that names the host before it is
   taken (the wallet frame or video frames). A permitted origin is still a party that sees the visitor's address
   whenever one of those cases occurs, which is why each row says which case it is. */
export const THIRD_PARTY = Object.freeze({
  /* the API host, named absolutely in the policy main promoted; production serves the API
     same-origin, so no page load reaches it, and it is kept because that policy is proven */
  apiHost: 'https://api.covex.studio',
  /* FALLBACK ONLY: live covenant balances and UTXOs for the recover page, and the wallet
     core's signed-transaction submit, when the site's own API is unreachable or answers 5xx
     (lib/kaspaPublicApi.js, wallet/core/broadcast.js, lib/redeemer/covenantRedeemer.js). The
     explorer and the covenant page never fall back. No page load reaches it. */
  chainApi: 'https://api.kaspa.org',
  /* FALLBACK ONLY, and only on a user action: the in-browser recovery broadcast's direct node
     sockets, walked when both REST endpoints are down; named in the shipped code */
  chainApiSocket: 'wss://api.kaspa.org',
  fallbackNodeSocket: 'wss://kas.fyi',
  /* No font provider. The brand faces are served from this origin (frontend/public/fonts,
     declared by frontend/src/fonts.css) since 2026-09-07; before that the shell fetched a
     stylesheet from the font provider on every page and the font files behind it from its
     file host, and both origins sat in style-src and font-src below. */
  /* No DAG visualizer host. The backdrop frames a PATH on this origin and the edge relays the
     upstream page, its assets and its data API (deploy/dag-relay.mjs, and the two nginx
     locations that carry its substitutions), so a visitor's browser never resolves that host.
     frame-src is 'self' for it, and an entry here would be an origin nothing loads. */
  /* USER ACTION ONLY: creator video frames, mounted when a reader presses play on the block's
     first-party cover, which names the host (lib/puckBlocks.jsx VideoFacade) */
  videoFrames: Object.freeze(['https://www.youtube-nocookie.com', 'https://player.vimeo.com']),
  /* USER ACTION ONLY: the hosted wallet opens inside a frame when a visitor chooses it. */
  hostedWalletFrame: 'https://wallet.covex.studio',
});

/**
 * The ENFORCING policy. This is the policy main promoted on 2026-09-06, proven against the built
 * bundle and against the live site. Fonts later moved onto this origin, so style-src and
 * font-src no longer name their provider. The hosted wallet now opens in an iframe after a
 * user click, so frame-src also admits wallet.covex.studio on the site and staging shells.
 * The /tools/ variant does not load that wallet frame. The origins and header-parity gates
 * grade the generated policies against the built bundle and both nginx configs.
 *
 * THE TOOLS VARIANT IS A FIX, NOT A PREFERENCE. The promotion pinned the app shell's two inline
 * script hashes and served that same policy on /tools/, where two plain HTML pages carry inline
 * scripts of their own and the offline signer imports its glue from a blob: URL. Measured on the
 * live site at 03:0x on 2026-09-06, with the policy enforcing: both of the cold-recovery tool's
 * scripts were refused (window.initWasm undefined, so the signer could not initialize at all)
 * and the DAA page rendered nothing. That is the recover-without-Covex path. The tools variant
 * carries those pages' own hashes and blob: in script-src, and nothing else changes.
 */
export function enforcedCsp(variant) {
  return policy(variant);
}

/**
 * The REPORT-ONLY twin: the same policy, plus the tightenings the measurement supports and the
 * sink that makes a soak mean something. It is deliberately STRICTER than what is enforced, so
 * what it reports is the next step rather than a repeat of today. Read it against
 * docs/security/ASSET-GRAPH.md; scripts/check-csp-traces-measurement.mjs reads it against the
 * JSON and fails in both directions.
 *
 * Style is split here and not in the enforced policy: style-src-elem is hashed (the measurement
 * saw exactly one inline style element on the shell and one per tool page; the font stylesheet
 * it used to see from the provider is same-origin since 2026-09-07 and is covered by 'self'),
 * while style-src-attr keeps a narrow 'unsafe-inline' for the markup-written style attributes on
 * the tool pages and inside creator content. The plain style-src line stays as the fallback for
 * engines without the split, and it carries 'unsafe-inline' WITHOUT a hash, because a hash beside
 * 'unsafe-inline' silently disables 'unsafe-inline'.
 */
export function reportOnlyCsp(variant) {
  frameAncestors(variant); // validates
  // The enforcing creator policy still permits inline scripts and blob media, because
  // creator documents carry them. This candidate cannot: the traces gate refuses
  // script-src 'unsafe-inline', and it refuses a blob scheme no creator page measured.
  if (variant === 'creator') return creatorReportOnly();
  const q = (h) => `'${h}'`;
  const tools = variant === 'tools';
  const scriptHashes = tools ? TOOL_SCRIPT_HASHES : SHELL_SCRIPT_HASHES;
  const styleHashes = tools ? TOOL_STYLE_HASHES : SHELL_STYLE_HASHES;
  return [
    "default-src 'self'",
    `script-src 'self' 'wasm-unsafe-eval'${tools ? ' blob:' : ''} ${scriptHashes.map(q).join(' ')}`,
    "style-src 'self' 'unsafe-inline'",
    `style-src-elem 'self' ${styleHashes.map(q).join(' ')}`,
    "style-src-attr 'unsafe-inline'",
    tools ? "img-src 'self'" : "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self' ${THIRD_PARTY.chainApi} ${THIRD_PARTY.chainApiSocket} ${THIRD_PARTY.fallbackNodeSocket}`,
    tools ? "frame-src 'none'" : `frame-src 'self' ${THIRD_PARTY.hostedWalletFrame} ${THIRD_PARTY.videoFrames.join(' ')}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    `frame-ancestors ${frameAncestors(variant)}`,
    "form-action 'self'",
    `report-uri ${REPORT_PATH}`,
    `report-to ${REPORT_GROUP}`,
  ].join('; ');
}

/**
 * The one policy body both headers are built from, per variant.
 */
function policy(variant) {
  if (variant === 'creator') return creatorPolicy();
  const q = (h) => `'${h}'`;
  const scriptHashes = variant === 'tools'
    ? [...SHELL_SCRIPT_HASHES, ...TOOL_SCRIPT_HASHES]
    : SHELL_SCRIPT_HASHES;
  // blob: for the offline signer's glue, which it imports from a blob URL it creates itself.
  const scriptBlob = variant === 'tools' ? ' blob:' : '';
  return [
    "default-src 'self'",
    `script-src 'self' 'wasm-unsafe-eval'${scriptBlob} ${scriptHashes.map(q).join(' ')}`,
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "img-src 'self' data: blob:",
    `connect-src 'self' ${THIRD_PARTY.apiHost} ${THIRD_PARTY.chainApi} ${THIRD_PARTY.chainApiSocket} ${THIRD_PARTY.fallbackNodeSocket}`,
    variant === 'tools'
      ? `frame-src 'self' blob: ${THIRD_PARTY.videoFrames.join(' ')}`
      : `frame-src 'self' blob: ${THIRD_PARTY.hostedWalletFrame} ${THIRD_PARTY.videoFrames.join(' ')}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    `frame-ancestors ${frameAncestors(variant)}`,
    "form-action 'self'",
    `report-uri ${REPORT_PATH}`,
    `report-to ${REPORT_GROUP}`,
  ].join('; ');
}

function creatorPolicy() {
  return [
    "default-src 'none'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "connect-src 'none'",
    `frame-src ${THIRD_PARTY.videoFrames.join(' ')}`,
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'self'",
    "form-action 'none'",
    `report-uri ${REPORT_PATH}`,
    `report-to ${REPORT_GROUP}`,
  ].join('; ');
}

function creatorReportOnly() {
  return [
    "default-src 'none'",
    // The runner is an inline script because the frame's sandbox origin is unique.
    // This hash is that script. Creator documents installed afterwards are the
    // known fixture exception, not part of this candidate.
    "script-src 'self' 'sha256-tTuugqFzL36zx8DBT8M0BCsgPdeI6lcPiIERlQnrZEY='",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "img-src 'self'",
    "media-src 'self'",
    "connect-src 'none'",
    `frame-src ${THIRD_PARTY.videoFrames.join(' ')}`,
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'self'",
    "form-action 'none'",
    `report-uri ${REPORT_PATH}`,
    `report-to ${REPORT_GROUP}`,
  ].join('; ');
}

export const VARIANTS = Object.freeze(['site', 'embed', 'tools', 'creator']);

function frameAncestors(variant) {
  if (variant === 'embed') return '*';
  if (variant === 'site' || variant === 'tools' || variant === 'creator') return "'self'";
  throw new Error(`security-headers: unknown variant ${variant}`);
}

/**
 * The managed header set for a variant, in writing order. An entry with a null value means the
 * header is NOT sent in that variant (X-Frame-Options on the embed carve-out).
 * @param {'site'|'embed'|'tools'|'creator'} variant
 * @returns {Array<{name: string, value: string|null}>}
 */
export function headersFor(variant) {
  frameAncestors(variant); // validates
  return [
    { name: 'Strict-Transport-Security', value: STRICT_TRANSPORT_SECURITY },
    { name: 'X-Content-Type-Options', value: X_CONTENT_TYPE_OPTIONS },
    /* Redundant beside frame-ancestors for every current browser; kept for agents too old to
       read the policy, and omitted where the policy says "any ancestor", which this header
       cannot express. */
    { name: 'X-Frame-Options', value: variant === 'embed' ? null : 'SAMEORIGIN' },
    { name: 'Referrer-Policy', value: REFERRER_POLICY },
    { name: 'Permissions-Policy', value: PERMISSIONS_POLICY },
    { name: 'Reporting-Endpoints', value: REPORTING_ENDPOINTS },
    { name: 'Content-Security-Policy', value: enforcedCsp(variant) },
    { name: 'Content-Security-Policy-Report-Only', value: reportOnlyCsp(variant) },
  ];
}

/** Which variant a served path belongs to. */
export function variantForPath(pathname) {
  if (pathname === '/creator-frame.html') return 'creator';
  if (/^\/embed\//.test(pathname)) return 'embed';
  if (/^\/tools\//.test(pathname)) return 'tools';
  return 'site';
}

/** Which variant an nginx block opener (`location ^~ /embed/ {`, `server {`) belongs to. */
export function variantForLocation(openerLine) {
  if (/\/creator-frame\.html/.test(openerLine)) return 'creator';
  if (/\/embed\//.test(openerLine)) return 'embed';
  if (/\/tools\//.test(openerLine)) return 'tools';
  return 'site';
}
