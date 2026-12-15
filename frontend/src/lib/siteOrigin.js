// siteOrigin.js - the SINGLE place the frontend decides where the Covex SITE lives.
//
// This is the sibling of apiBase.js and deliberately mirrors its shape, because the two
// answer different questions and conflating them is how a preview deployment ends up
// advertising production URLs:
//
//   apiBase.js    "where do I send backend calls?"        VITE_API_BASE
//   siteOrigin.js "what absolute URL am I served from?"   VITE_SITE_ORIGIN
//
// It is used for the things that must be an ABSOLUTE url even on a same-origin page:
// the per-route <link rel="canonical"> and og:url, and the share fallback when there is
// no window. A relative path is not legal in any of those.
//
// DEFAULT: unset means `https://covex.studio`, which is exactly the literal that used to
// be pasted into each of those call sites, so an unconfigured build (including the current
// production build, which sets only VITE_API_BASE) emits byte-identical markup.
//
// Trailing slashes are stripped so `${SITE_ORIGIN}${path}` never produces a double slash.
export const SITE_ORIGIN = (import.meta.env.VITE_SITE_ORIGIN || 'https://covex.studio').replace(
  /\/+$/,
  '',
);

/**
 * Build an absolute URL on the public site.
 *
 * @param {string} path - a site path, with or without a leading slash. '' and '/' both
 *                        return the bare origin (no trailing slash), which is what a
 *                        canonical link for the homepage must be.
 * @returns {string}
 */
export function siteUrl(path = '') {
  const p = String(path ?? '');
  if (p === '' || p === '/') return SITE_ORIGIN;
  return `${SITE_ORIGIN}/${p.replace(/^\/+/, '')}`;
}
