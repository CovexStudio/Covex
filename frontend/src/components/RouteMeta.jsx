import { useEffect, useLayoutEffect, useState } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { SITE_TAB_TITLE } from '../siteRules.js';
import { siteUrl } from '../lib/siteOrigin';
import { followHash, isLegacyExploreLink } from '../lib/scrollToHash';
import { scrollToTop, scrollToTopSettled, shouldResetScroll } from '../lib/scrollToTop';
import { pageTitle, subscribePageTitle, getPageTitleOverride } from '../lib/pageTitle.js';
import { kindLabel, siteKindOf } from '../sites/siteKinds.js';
import { ROUTES, SHARE_TITLE, DEFAULT_DESC, EVENT_DESC, STUDIO_DESC, cardOf, shareTitleOf, routeMetadata } from '../lib/shareCards.js';

/*
 * RouteMeta: the tab title, meta description, canonical link, and
 * Open Graph url/title/description.
 *
 * Client-side only. This improves browser tab titles and JS-executing crawlers
 * (e.g. Googlebot). Static social unfurls for covenants are served per-id by the
 * backend (GET /og/covenant/:id); the static index.html carries the site-wide
 * defaults for non-JS crawlers. Copy is honesty-disciplined:
 * nothing here claims on-chain / trustless / ZK-verified beyond what is true, and
 * no em-dashes (the CI byte-gate).
 */

// Tab titles are short: "Explore, Covex". Event sites may override with the event name.
// Share titles, descriptions and cards live in lib/shareCards.js, which the publish step
// also reads to write the static head of each route shell for crawlers that never run this code.
function eventTitle(pathname) {
  if (pathname.startsWith('/studio/games/chess')) return 'Chess';
  const m = pathname.match(/^\/(?:studio\/)?c\/([^/]+)/);
  if (!m) return '';
  const k = siteKindOf(m[1]);
  return k ? kindLabel(k) : '';
}

export default function RouteMeta() {
  const { pathname, hash, key } = useLocation();
  const navigationType = useNavigationType();
  const navigate = useNavigate();
  // Old links to /#explorer-results used to land partway down the home page. Explore is its own page now, so those links go to /explore, at the top.
  const legacyExplore = isLegacyExploreLink(pathname, hash);
  useLayoutEffect(() => {
    if (legacyExplore) navigate('/explore', { replace: true });
  }, [legacyExplore, navigate]);

  // EVERY navigation lands at the top of the page it goes to, not at the offset the
  // reader happened to be at when they clicked. lib/scrollToTop.js has existed for
  // this since the footer-recovery fix, but exactly ONE button called it, so the
  // rule it describes was true of one control and false everywhere else: a CTA in a
  // closing band (the About page's "Build your first covenant" card is a page-height
  // down) opened its destination already scrolled past the heading, which reads as
  // "the button jumped me to the bottom". Owner report 2026-08-18. Making this the
  // shell's job rather than each button's is the only version that cannot drift:
  // there is no per-link opt-in to forget on the next control someone adds.
  //
  // Three deliberate exclusions:
  //   - POP (back/forward). The browser's own history.scrollRestoration is 'auto'
  //     and restores the previous offset on a same-document pop, which is what a
  //     reader pressing Back actually wants. Forcing the top would fight it.
  //   - Any navigation carrying a fragment. followHash below owns those, and it
  //     retries across the lazy route's mount; scrolling to top underneath it would
  //     race that retry and sometimes win.
  //   - Nothing else. `key` is in the dependency list on purpose so a SAME-ROUTE
  // navigation still resets: the footer recovery card renders ON /recover too,
  //     where the click changes no pathname and used to move nothing at all.
  useEffect(() => {
    if (shouldResetScroll({ navigationType, hash })) return scrollToTopSettled();
    return undefined;
  }, [pathname, hash, key, navigationType]);

  // FRAGMENT LINKS, which nothing else in this app handled. The explorer's
  // "Indexed" chip and the covenant page's "What indexed means" link both point at
  // /about#indexed, and both landed the reader on the About hero about 4,700px
  // above the section they named: a client-side navigation never triggers the
  // browser's own fragment scroll, and on a hard load the fragment resolves before
  // the lazily imported route has mounted the section. RouteMeta is already this
  // shell's one useLocation consumer, so the handling lives here, once. followHash
  // retries for a short budget (that is the lazy-mount half) and returns its own
  // cancel, which is this effect's cleanup.
  useEffect(() => (legacyExplore ? undefined : followHash(hash)), [pathname, hash, legacyExplore]);

  // /claim and /sandbox#claim open Build at the top. Build renders the claim section
  // first, right under the title, without the claim id, so the fragment has no target to scroll to.
  const claimTop = pathname === '/sandbox' && hash === '#claim';
  useEffect(() => (claimTop ? scrollToTopSettled() : undefined), [claimTop, key]);

  const [override, setOverride] = useState(getPageTitleOverride);
  useEffect(() => subscribePageTitle(setOverride), []);

  useEffect(() => {
    // /covenant/:id/studio is the page builder. The covenant prefix would
    // otherwise title that tab Covenant.
    const policy = routeMetadata(pathname);
    const studioPage = /^\/covenant\/[^/]+\/studio\/?$/.test(pathname);
    const ev = eventTitle(pathname);
    const studioLock = /^\/studio\/[0-9a-fA-F]{64}/.test(pathname);
    const match = policy.route || (studioPage || studioLock
      ? { t: 'Studio', d: STUDIO_DESC, card: 'studio', s: 'Covex Studio: build the interface for your covenant' }
      : ev
        ? { t: ev, d: EVENT_DESC, card: 'events' }
      : ROUTES.find((r) => {
        if (r.p === '/') return pathname === '/' || pathname === '';
        return r.p.endsWith('/') ? pathname.startsWith(r.p) : pathname === r.p;
      }));
    const allowOverride = policy.index && !policy.route;
    const fromOverride = allowOverride && override && override.parts && override.parts.length
      ? pageTitle(...override.parts)
      : '';
    const tabTitle = fromOverride || (match ? pageTitle(match.t) : (pathname === '/' ? pageTitle('Explore') : SITE_TAB_TITLE));
    const shareTitle = fromOverride
      ? tabTitle
      : (pathname === '/' || pathname === '' || !match) ? SHARE_TITLE : shareTitleOf(match);
    const card = cardOf(match && match.card);
    const desc = (allowOverride && override && override.description) || (match ? match.d : DEFAULT_DESC);
    // Owner rule 13:40: the browser tab title is always just Covex, on every page and event site.
    // Page names stay in the share title only.
    document.title = SITE_TAB_TITLE;

    // Find-or-create a <head> element, then return it for attribute updates.
    const upsert = (selector, make) => {
      let el = document.head.querySelector(selector);
      if (!el) { el = make(); document.head.appendChild(el); }
      return el;
    };
    const meta = (attr, val) => () => {
      const m = document.createElement('meta');
      m.setAttribute(attr, val);
      return m;
    };

    upsert('meta[name="description"]', meta('name', 'description')).setAttribute('content', desc);

    upsert('meta[name="robots"]', meta('name', 'robots'))
      .setAttribute('content', policy.index ? 'index, follow' : 'noindex, nofollow');
    if (policy.canonical) {
      const url = siteUrl(policy.canonical);
      upsert('link[rel="canonical"]', () => {
        const l = document.createElement('link');
        l.setAttribute('rel', 'canonical');
        return l;
      }).setAttribute('href', url);
      upsert('meta[property="og:url"]', meta('property', 'og:url')).setAttribute('content', url);
    } else {
      document.head.querySelector('link[rel="canonical"]')?.remove();
      document.head.querySelector('meta[property="og:url"]')?.remove();
    }
    upsert('meta[property="og:title"]', meta('property', 'og:title')).setAttribute('content', shareTitle);
    upsert('meta[name="twitter:title"]', meta('name', 'twitter:title')).setAttribute('content', shareTitle);
    upsert('meta[property="og:description"]', meta('property', 'og:description')).setAttribute('content', desc);
    upsert('meta[name="twitter:description"]', meta('name', 'twitter:description')).setAttribute('content', desc);
    const imageUrl = siteUrl(card.file);
    upsert('meta[property="og:image"]', meta('property', 'og:image')).setAttribute('content', imageUrl);
    upsert('meta[name="twitter:image"]', meta('name', 'twitter:image')).setAttribute('content', imageUrl);
    upsert('meta[property="og:image:alt"]', meta('property', 'og:image:alt')).setAttribute('content', card.alt);
    upsert('meta[name="twitter:image:alt"]', meta('name', 'twitter:image:alt')).setAttribute('content', card.alt);
  }, [pathname, override]);
  return null;
}
