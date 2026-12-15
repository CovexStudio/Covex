// dag-relay.mjs - THE one description of how the live DAG backdrop is relayed through this
// origin, in one place, so the edge config and the local stand-in cannot drift apart.
//
// WHAT THIS IS FOR
// The page backdrop is a live BlockDAG view rendered by a small third-party single page app.
// Framing it directly told that party the address of every visitor on every page view. It is
// now framed from THIS origin instead: nginx proxies the visualizer's page and its data API,
// so the only host a visitor's browser contacts is the one they were already on. The third
// party sees this server. It does not see the visitor.
//
// BE HONEST ABOUT WHAT MOVED, NOT ABOUT WHAT VANISHED. The relay does not delete a party from
// the picture, it changes who talks to whom, and it has two costs that are stated wherever the
// feature is described (the privacy page and deploy/EGRESS.md). The header pause
// control only freezes backdrop motion. It does not state this relay.
// The two costs:
//   1. THIS SITE now sees the requests the third party used to see, because they come here
//      first. They are ordinary requests to this origin and are handled like any other.
//   2. The relayed code is served from THIS origin, so the browser runs it with this origin's
//      privileges. The frame is sandboxed to scripts and same-origin (it needs same-origin for
//      its own assets under our policy), which means it can read this origin's localStorage.
//      That is bounded by what this origin stores, which is display preferences: the hosted
//      wallet is deliberately NOT served here (deploy/nginx-covex-site.conf returns 404 for it)
//      precisely so no key material lives in this origin's storage. Upstream TLS is verified at
//      the edge so the bytes we re-serve are the bytes the upstream sent.
//
// THE SUBSTITUTIONS ARE THE WHOLE TRICK. The visualizer's own assets are RELATIVE
// (./static/js/..., ./static/css/..., ./favicon.png), so mounting it under a path needs no
// rewriting for them. Two things do need rewriting, and they are the list below:
//   * its data API authority is BAKED INTO the JS bundle as a literal, and the bundle prefixes
//     it with the page's protocol, so the literal is replaced with this server's own host plus
//     the relayed data path. That is why the replacement carries $host: the same bytes serve
//     production and staging, and neither names the other.
//   * the shell pulls two stylesheets from a font provider. This site self hosts its faces and
//     its policy names no font provider, so the two link elements are removed outright. The
//     policy is the backstop: style-src 'self' refuses a provider stylesheet before a request
//     is made, so an upstream that changes the markup costs a missing font, never a leak.
//
// WHO READS THIS FILE
//   deploy/nginx-covex-site.conf and deploy/nginx-covex-staging.conf carry NGINX_SUB_FILTERS
//   verbatim; frontend/src/__tests__/dagRelay.test.js asserts they still do, in both configs,
//   and that the frontend's frame source is the page path named here.
//   frontend/vite-plugin-dag-relay.js runs the same substitutions in a node stand-in, so
//   `npm run preview` can show the real thing locally (see that file for the switch).
// Nothing here talks to the network; this module is data plus one pure function.

/** Where the relayed page and its assets are mounted on this origin. */
export const DAG_PAGE_PREFIX = '/dag/';

/** Where the relayed data API is mounted on this origin. No trailing slash: the bundle
 *  concatenates "/head?..." onto it. */
export const DAG_DATA_PREFIX = '/dag-api';

/** The upstream page host, and the upstream data authority as the bundle spells it. */
export const DAG_UPSTREAM_PAGE_HOST = 'kgi.kaspad.net';
export const DAG_UPSTREAM_DATA_AUTHORITY = 'kgi.kaspad.net:3147';

/**
 * The two font-provider stylesheet elements the upstream shell carries, byte for byte as it
 * serves them (measured 2026-09-07). They are removed, not rewritten: this site serves its own
 * faces and the visualizer falls back to the system stack its own CSS already names.
 */
export const FONT_PROVIDER_LINKS = Object.freeze([
  '<link rel="stylesheet" href="https://fonts.googleapis.com/css?family=Roboto:300,400,500,700&display=swap"/>',
  '<link rel="stylesheet" href="https://fonts.googleapis.com/css?family=Red Hat Mono:300,400,500,700&display=swap"/>',
]);

/**
 * The substitutions applied to every relayed HTML and JavaScript response, in order.
 * @param {string} host the Host the visitor asked for, so the same bytes work on every hostname
 * @returns {Array<[string, string]>} find/replace pairs, applied to every occurrence
 */
export function substitutions(host) {
  return [
    [DAG_UPSTREAM_DATA_AUTHORITY, `${host}${DAG_DATA_PREFIX}`],
    ...FONT_PROVIDER_LINKS.map((tag) => [tag, '']),
  ];
}

/**
 * Apply the substitutions to one relayed body. Pure: same input, same output, no network.
 * @param {string} text
 * @param {string} host
 */
export function rewriteRelayed(text, host) {
  let out = text;
  for (const [find, replace] of substitutions(host)) out = out.split(find).join(replace);
  return out;
}

/**
 * The exact sub_filter lines both nginx configs must carry, unindented. $host is nginx's, not a
 * template hole: nginx expands it per request, which is what keeps production and staging on
 * their own hostnames with one set of bytes.
 */
export const NGINX_SUB_FILTERS = Object.freeze([
  `sub_filter '${DAG_UPSTREAM_DATA_AUTHORITY}' '$host${DAG_DATA_PREFIX}';`,
  ...FONT_PROVIDER_LINKS.map((tag) => `sub_filter '${tag}' '';`),
]);
