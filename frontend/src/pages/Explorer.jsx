import CreatorEventCard, { PlatformMeta, PlatformActions } from '../sites/CreatorEventCard.jsx'; // Studio events in the one events list
import { useCreatorEvents } from '../lib/platform/useCreatorEvents.js';
import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChainId } from '../components/ChainId.jsx';
import usePrefersReducedMotion from '../lib/usePrefersReducedMotion';
import MotionStaggerGrid from '../components/MotionStaggerGrid';

import EventStudioCard from '../components/EventStudioCard';
import { creatorTierLabel } from '../components/ExploreCardFacts.jsx';
import { exploreCardLive } from '../lib/exploreCardLive.js';
import EventCreatorMark from '../components/EventCreatorMark.jsx';
import { tierMarkFor } from '../lib/tierPalette.js';
// ICONOGRAPHY RULING (applied across this page): a glyph justifies its place only if it
// encodes state the adjacent text does not already state, or IS the affordance (copy,
// a chevron on a control, the caret on a select). A glyph that decorates a noun is
// deleted, and a glyph that duplicates the word beside it is deleted. What went, and
// what it cost: the 13-entry CATEGORY_ICON set (a category is a word), the seven hero
// capability-chip glyphs (seven glyphs for seven nouns is the exact "generated filler"
// read), the three glyphs on the hero snapshot labels (labels are already labels), the
// Layers / Lock glyphs beside the list header, the Sparkles on Custom UI, the Clock on
// the false Pending chip, the tier chip glyph, the icon inside the enforcement chip
// (see components/TrustBadge.jsx) and the 26px glyph-in-a-tile in every empty state.
// Measured before: 152 SVGs on this page, four in every indexed card.
import { Search, ChevronRight, ChevronDown, KeyRound, Repeat, ArrowRight, AlertTriangle, X } from '../lib/icons.js';

import Spinner from '../components/ui/Spinner';
import { HOUSE_COVENANT_IDS, HOUSE_CREATOR_ADDRESSES, isHouseCovenant } from '../lib/houseCovenants.js';
import { creatorPending, useCreatorResolution, withResolvedCreator } from '../lib/creatorResolve.js';
import AutoLoadSentinel from '../components/AutoLoadSentinel.jsx';

// Cards the visitor can see in the results; the sentinel pauses after pages that add none.
const countExplorerCards = () => (typeof document === 'undefined' ? 0 : document.querySelectorAll('#explorer-results a[href^="/covenant/"]').length);
import CovenantCardSkeleton from '../components/ui/CovenantCardSkeleton';
import { Button } from '../components/ui/Button';
import { readCovenantsResponse, formatHoldingKas } from '../lib/explorerResponse';
import { ACTIVE_PLACEMENT_RANKS, sortExplorerCovenants } from '../lib/explorerSort.js';
import { applyCreatorPlacement, attachCreatorPlacements, creatorAddressOf, designedEventSite, isGenericExploreTitle, lookupCreatorPlacements, publishedSiteTvl, chainTvlKas, sortPublicEvents, sortStudioEventMarkets, uniqueExploreRows } from '../lib/eventOrder.js';
import { EMPTY_MARK } from '../siteRules.js';
import { CHESS_EVENT_TX } from '../lib/standingEvents.js';

import { useLiveBalances } from '../lib/useLiveBalances';
import { fetchAddressTransactions, fetchAddressUtxos } from '../lib/kaspaPublicApi';
import { followLiveP2sh, liveReadingWithFollow } from '../lib/liveP2shFollow.js';
// The single place the UI decides what a covenant holds. `isSpentByLiveBalance` is no longer
// imported here: spent/active is now decided by fundingStateWithLive, which folds a successful live
// reading over the backend's VERIFIED state instead of falling back to the archival is_active flag.
import { fundingStateWithLive, displayBalanceWithLive, deployTimeKas, hopAwareFunding, FUNDED, EMPTY, UNVERIFIED } from '../lib/covenantFunding.js';
import { apiUrl, wsUrl } from '../lib/apiBase';
import { pacedFetch } from '../lib/edgeReadPace.js';
import { loadCreatorSitePreview } from '../lib/creatorSitePreview.js';
import { fetchStudioMarketQuote, inferEventFeedSymbol } from '../lib/studioMarketFeed.js';
import { buildCovenantListParams, isArtifactRow, isPostToccataCovenant } from '../lib/explorerQuery';
import {
  catalogIdsMatching,
  expandSearchQuery,
  isOutdatedSearchId,
  kindStemsFromRows,
  mergeSearchRows,
  rankSearchRows,
  rowMatchesSearch,
  searchResultGroups,
  STUDIO_PREFETCH_IDS,
} from '../lib/eventSearch.js';
import { humanizeCovenantType, hasRealDescription } from '../lib/covenantType.js';
import {
  buildHiddenMarketPublicationIndex,
  isPublishedCovenantCatalogueEligible,
  marketIsListedEvent,
} from '../lib/marketOwnership.js';
import {
  buildReviewedEventIndex,
  covenantIsEventPublication,
  eventAllowsBuy,
  eventForCovenant,
  eventStatusLabel,
  overlayStatusOnStudioLive,
} from '../lib/eventLifecycle.js';
import { adaptLegacyStudioDocument } from '../lib/studioDocument.js';
import { readStudioConfigByAlias } from '../lib/studioConfigAlias.js';
import { exploreAllowed } from '../lib/exploreAllowlist.js';
import { exploreEventListed, useExploreEvents } from '../lib/exploreEvents.js';
import { exploreCardHits } from '../lib/exploreCardSearch.js'; // search finds the cards the grid shows
import { coverFactsFromRow } from '../lib/studioCover.jsx';

import { useWallet, getCurrentNetwork } from '../components/WalletContext';
// Has actual custom UI HTML (from Covenant Studio / custom paste). List endpoints send a
// lightweight has_custom_ui flag; detail responses still include the full custom_ui_html payload.
// (Inlined here when components/GamePreview.jsx - a game-detection helper module - was removed.)
/**
 * Does a creator actually BUILD this covenant a page in Covex Studio?
 *
 * Owner rule: the bigger card is for a covenant with an interactive UI made in
 * Studio, not for every indexed script commitment. Two things made plain crawled
 * covenants render wide, and both are answered here.
 *
 * 1. THE TWO ENDPOINTS DISAGREE ABOUT has_custom_ui, and only one of them is
 *    honest. The LIST flag comes from
 *      SELECT DISTINCT covenant_id FROM generated_uis WHERE tier != 'EXPLORER'
 *    ("only genuine creator UIs count"). The DETAIL flag is just
 *    `!custom_ui_html.is_empty()`, which is TRUE for the EXPLORER-tier blob the
 * indexer auto-writes for EVERY covenant. Verified on one covenant: the list
 *    said false, the detail said true with 4128 chars of auto HTML.
 *    The realtime stream inserts DETAIL-shaped rows, which is exactly why only
 *    the freshly-arrived "NEW" cards were wide. So when a row carries the
 *    precise field, trust that; never trust the detail's broad boolean.
 * 2. `interactive` is NOT a design signal at all. It means the redeem script is
 *    on record and unspent, i.e. the covenant is CLAIMABLE. Ordinary crawled
 *    commitments qualify, so ORing it in widened cards that have no page.
 *
 * The custom_ui_html fallback keeps the same "creator only" meaning: an auto
 * blob arrives with custom_ui_source 'auto' and is rejected by the first branch
 * before it can reach here.
 */
// Two-ticket markets publish HTML on both sides. Explorer shows the YES page once.
const EVENT_GRID = 'grid grid-cols-1 items-stretch gap-4 lg:gap-5 md:grid-cols-3';

function isLiveKeywordQuery(raw) {
  const q = String(raw || '').trim();
  if (q.length < 2) return false;
  if (q.startsWith('kaspa:') || q.startsWith('kaspatest:')) return false;
  if (looksLikeCovenantId(q)) return false;
  if (q.toLowerCase().endsWith('.kas') || q.toLowerCase().endsWith('.k')) return false;
  return true;
}

const MARKET_PAIR_HIDDEN_TX = new Set([
  '026c8d708704f40ff5b02bb155d32d30433e07c49842c87ead26189628670679',
  '3b15a234c51a831bb7180167fabb253d55c5f9afff8d1c2406598f2ae23ef60b',
  '4629bdaca4a9778c9435940d7d842a17d534cb69ca9d088a776f33155c0de1e5',
  '06989b50cb9e0b1ebadd87820ed375dc610cab63eaa5466588ca412ecc64bf78',
  '7dcf49a0fef9c4ab545ef14d4d0eafc4fee0d202f027c318127007979d346636',
  '02fa8e5d680dedeead3d00b6b8a838057c5b8d91f266de451fefdd47deaabc6c',
  '247213ca93d398b316e04577f4bb206de68c31989b73f98b9b5fd97540ac16ae',
  'b463918cd14cbe958f97db6a6046141ad08b68e8f8d29e82b63966d97b87e491',
  '615e7d02841bc024b7b0420bd66bcb2e4aa5af0c773dbc69c3294d21e1e6ecc3',
  'e8c97c9238c4e109a6e40224ba3db9c069f7402ba82ee69eac5b51de32341ca1',
  'bee525fd9dad08542b8b0fa62d1344725726115e05cceab1a587aa55aad6566e',
]);
const COVENANT_ART = {
  '5f243f173c7709d5dc1d96c258af20bfe03e2d2a1f1f097598fb0135075d1187': '/explore/vault-door.jpg',
  '29621cdde7ece657b417d93b12d39331f9cfe5a8e8b8d05cd6ed23f47e35d135': '/explore/quiet-chair.jpg',
  'c758dc803c3689c08603aa6dcf72a71ae80b9576e35f9dfdf4842596dbdc935d': '/explore/sealed-envelope.jpg',
  '865d6e1f71322b87cd4164d614933873e90f42b6cb9aedea8fa06ec76ae15b94': '/explore/wall-switch.jpg',
  'e3fc4d1337ef31db676b2a040b60add6ae81e64e0d6d80d059b53a4d23af924d': '/explore/dawn-vault.jpg',
  'f6cc3e62b187076ec85e4a12c08db8429d822e3bc6b3446a52723bedf31f1c2e': '/explore/hourglass-hall.jpg',
  'ae2e7c94f04fcae5b4ef035388be8409fe5a71d6a0bcb1483e67b1131e382e31': '/explore/wax-desk.jpg',
};

function cardPhoto(txId, poster) {
  const given = String(poster || '').trim();
  const path = given.split('?')[0];
  if (given.charAt(0) === '/' && given.charAt(1) !== '/' && path !== '/explore/covenant.jpg') return given;
  return COVENANT_ART[bareTx(txId)] || given;
}

// Covex's own covenants (owner rule t55u) live in lib/houseCovenants.js: ids, house
// creator wallets and room kinds. They are never listed.
const MARKET_POOLS = {
  'b296139e539a298736131ca983470af44fdaca5c2af4a43e71eb203d67058237': {
    yes_address: 'kaspa:pp0p7fd6w86zay2nj9rh5d45y4ktgu30zvc8dgxwjfp9sxfg2040y24x3g7zr',
    no_address: 'kaspa:pzjcmdm60dq7mk0ys53taxju4cgfyjlzxht52lfzx9grsldxq725utfn8djhw',
  },
  '1c4e1c3f7a5c673d98e6b13fb7616f17da2cb08b44458c2f75e340041e54b929': {
    yes_address: 'kaspa:prjt83xrk48cawrgpgvkmwj8w357zn09lhyastwjezg2n47v79phgrz5d5zdw',
    no_address: 'kaspa:prcm7zk3x7guhjcf3vehrky383cgc30fjlefsp8rcrr3ny57zvg6509s8p55f',
  },
  '75cd72554f9fe55560fe7a547d6cd8fef23ce3a03540e5f3d723fee069cf411c': {
    yes_address: 'kaspa:pzsjnww9lrjzv3yv5pdtsa9l33efcu2vcwz08ewwv96xwr92mqjc7yle4sqz2',
  },
  '6fedfc58cd64d7147af887cd481958bd3f97c4be5d4f0d965ac944936e2f3779': {
    kind: 'seats',
    white_address: 'kaspa:prdl8zrg4gda0yqff72eusewqxnau82mcgtxy6lpaaxqx75eyfnfceacqymfu',
    black_address: 'kaspa:ppmnvkfy5srd0gqjfgq4wvxzmpq6me45uwzyl0e535gsx9nx9626vd0gjzt36',
  },
};
function bareTx(id) {
  return String(id || '').split(':')[0];
}
function isClosedPlayEvent(c) {
  const id = bareTx(c && c.tx_id);
  if (!id) return false;
  if (MARKET_PAIR_HIDDEN_TX.has(id) || MARKET_PAIR_HIDDEN_TX.has(c.tx_id)) return true;
  const ct = String(c?.covenant_type || '').toLowerCase();
  if (ct.includes('parimutuel') || ct.includes('zk_market') || ct.includes('zk_chess') || ct.includes('zk_game')) return true;
  const kind = String(c?.redeem_kind || '').toLowerCase();
  return kind.startsWith('parimutuel') || kind.startsWith('zk_');
}

function isHiddenMarketPair(c, catalog) {
  const id = bareTx(c && c.tx_id);
  if (!id) return false;
  if (MARKET_PAIR_HIDDEN_TX.has(c.tx_id) || MARKET_PAIR_HIDDEN_TX.has(id)) return true;
  if (catalog) {
    for (const st of Object.values(catalog)) {
      const no = bareTx(st?.theme?.market?.no_txid);
      if (no && no === id) return true;
    }
  }
  return false;
}
function isPublishedExploreSite(c) {
  const id = bareTx(c && c.tx_id);
  if (id && HOUSE_COVENANT_IDS.has(id)) return false;
  return c?.has_custom_ui === true || c?.custom_ui_source === 'creator';
}

function explorerDisplayName(c, catalog) {
  const id = bareTx(c && c.tx_id);
  const st = catalog && catalog[id];
  const fromPage = pageTitleFromConfig({
    name: st?.name,
    puck_data: {
      root: { props: { title: st?.root?.title || '' } },
      content: Array.isArray(st?.blocks) ? st.blocks : [],
    },
  });
  if (fromPage && !isGenericExploreTitle(fromPage)) return fromPage;
  return covenantDisplayName(c);
}
function poolsFromTheme(theme) {
  if (!theme || typeof theme !== 'object') return null;
  const seats = theme.seats;
  if (seats && (seats.white_address || seats.black_address || seats.pot_address)) {
    return {
      kind: 'seats',
      white_address: seats.white_address || '',
      black_address: seats.black_address || '',
      pot_address: seats.pot_address || '',
      white_label: seats.white_label || 'White',
      black_label: seats.black_label || 'Black',
    };
  }
  const market = theme.market;
  if (market && (market.yes_address || market.no_address)) {
    return {
      kind: 'market',
      yes_address: market.yes_address || '',
      no_address: market.no_address || '',
      yes_label: market.yes_label || 'YES',
      no_label: market.no_label || 'NO',
    };
  }
  return null;
}

function readErrorMessage(error) {
  return error?.name === 'ReadQueueBusy' || error?.status === 429
    ? 'Too many requests. Wait a moment and try again.'
    : 'Could not load covenants. Please try again.';
}

async function explorerJson(response, allowMissing = false) {
  if (allowMissing && response.status === 404) return {};
  if (!response.ok) {
    const error = new Error(readErrorMessage(response));
    error.status = response.status;
    throw error;
  }
  const data = await response.json();
  if (!data || data.error) throw new Error(readErrorMessage());
  return data;
}

async function fetchJsonTimed(url, ms = 4000, priority = 1, signal) {
  try {
    // The timeout covers the read itself. Time spent waiting for a slot must
    // not count, or a queued catalogue read would abort before it started.
    const r = await pacedFetch(url, { signal }, { priority, timeoutMs: ms });
    if (!r || !r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}


function useMainnetTipDaa() {
  const [tip, setTip] = useState(null);
  useEffect(() => {
    let stop = false;
    const ctrl = new AbortController();
    let pending = false;
    const pull = () => {
      if (pending || (typeof document !== 'undefined' && document.hidden)) return;
      pending = true;
      fetchJsonTimed(apiUrl('/status'), 4000, 1, ctrl.signal).then((d) => {
        const n = Number(d?.node_sync?.mainnet?.tip_daa);
        if (!stop && n > 0) setTip(n);
      }).finally(() => { pending = false; });
    };
    pull();
    const timer = setInterval(pull, 20000);
    const onVisibility = () => { if (!document.hidden) pull(); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop = true;
      ctrl.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);
  return tip;
}

function useSignedQuotes(symbols) {
  const key = [...new Set((symbols || []).filter(Boolean))].sort().join(',');
  const [quotes, setQuotes] = useState({});
  useEffect(() => {
    if (!key) return undefined;
    let stop = false;
    const ctrl = new AbortController();
    let pending = false;
    const load = () => {
      if (pending || document.hidden) return;
      pending = true;
      Promise.all(key.split(',').map((symbol) => (
        fetchStudioMarketQuote(symbol, ctrl.signal)
          .then((quote) => [symbol, quote])
          .catch(() => [symbol, null])
      ))).then((rows) => {
        if (stop) return;
        setQuotes(Object.fromEntries(rows.filter(([, quote]) => quote)));
      }).finally(() => { pending = false; });
    };
    load();
    const timer = setInterval(load, 20000);
    return () => { stop = true; ctrl.abort(); clearInterval(timer); };
  }, [key]);
  return quotes;
}

function sameOriginPhoto(value) {
  return typeof value === 'string' && value.charAt(0) === '/' && value.charAt(1) !== '/';
}

function genericCardPhoto(value) {
  return String(value || '').split('?')[0] === '/explore/covenant.jpg';
}

function studioBackground(theme, html, blocks) {
  const t = theme && (theme.background_image || theme.backgroundImage);
  const photoFrom = (block) => {
    const p = block && block.props ? block.props : {};
    return p.backgroundImageUrl || p.imageUrl || p.backgroundImage || '';
  };
  const hero = (blocks || []).find((block) => block && (block.type === 'HeroImage' || block.type === 'SplitHero' || block.type === 'CoverStage' || block.type === 'ImageBlock'));
  const heroUrl = photoFrom(hero);
  if (sameOriginPhoto(heroUrl) && !genericCardPhoto(heroUrl)) return heroUrl;
  if (sameOriginPhoto(t) && !genericCardPhoto(t)) return t;
  if (sameOriginPhoto(t)) return t;
  const m = String(html || '').match(/url\(["'](\/bg-[^"']+\.(?:jpg|jpeg|png|webp)[^"']*)["']\)/i);
  return m ? m[1] : '';
}

function eventHook(name, question) {
  const q = String(question || '').replace(/\s+/g, ' ').trim();
  if (q) return q.endsWith('?') ? `${q} Open the page to read the lock.` : q;
  return 'Open the page to read the lock.';
}

const PARTICIPATION_CLOSED = new Set();


function featuredStatus(name, eventStatus, fundedLabel) {
  if (eventStatus) return eventStatus;
  if (PARTICIPATION_CLOSED.has(name)) return 'Closed';
  return fundedLabel;
}


function fetchMainnetPaidStatus(addr, signal, priority = 1) {
  return pacedFetch(
    apiUrl(`/paid-status?address=${encodeURIComponent(addr)}&network=mainnet`),
    { signal },
    { priority, timeoutMs: 4000 },
  ).then((paid) => {
    if (!paid || !paid.ok) return null;
    return paid.json();
  }).catch((error) => {
    if (signal?.aborted || error?.name === 'AbortError') throw error;
    return null;
  });
}

function useStampCreatorPlacements(addressKey, priority, setPlacementByAddress) {
  // A new page often contains all the previously displayed creators. Reuse
  // only recent successful placement reads in this mounted list.
  const seen = useRef(new Map());
  useEffect(() => {
    const now = Date.now();
    const addrs = addressKey ? addressKey.split('\n').filter((addr) => !seen.current.has(addr) || now - seen.current.get(addr) >= 8000) : [];
    if (!addrs.length) return undefined;
    const controller = new AbortController();
    let stopped = false;
    (async () => {
      const found = {};
      for (let i = 0; i < addrs.length; i += 5) {
        const batch = await lookupCreatorPlacements(addrs.slice(i, i + 5), (addr) => fetchMainnetPaidStatus(addr, controller.signal, priority));
        if (stopped) return null;
        Object.assign(found, batch);
      }
      return found;
    })().then((found) => {
        if (stopped || !found) return;
        for (const addr of Object.keys(found)) seen.current.set(addr, Date.now());
        while (seen.current.size > 256) seen.current.delete(seen.current.keys().next().value);
        setPlacementByAddress((prev) => {
          const next = { ...prev };
          let changed = false;
          for (const [addr, placed] of Object.entries(found)) {
            if (placed) {
              const prior = prev[addr];
              if (!prior
                || prior.placement_rank !== placed.placement_rank
                || prior.placement_expires_at !== placed.placement_expires_at
                || prior.creator_tier !== placed.creator_tier) {
                next[addr] = placed;
                changed = true;
              }
            } else if (Object.prototype.hasOwnProperty.call(prev, addr) && prev[addr]) {
              next[addr] = null;
              changed = true;
            } else if (!Object.prototype.hasOwnProperty.call(prev, addr)) {
              next[addr] = null;
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      })
      .catch((error) => {
        if (error?.name === 'AbortError') return;
      });
    return () => {
      stopped = true;
      controller.abort();
    };
  }, [addressKey, priority, setPlacementByAddress]);
}

function puckBlocks(cfg) {
  if (!cfg || typeof cfg !== 'object') return [];
  const nested = cfg.custom_ui_config && typeof cfg.custom_ui_config === 'object' ? cfg.custom_ui_config : {};
  const content = cfg.puck_data?.content || nested.puck_data?.content || nested.content;
  return Array.isArray(content) ? content : [];
}

function parseStudioConfig(d) {
  if (!d || typeof d !== 'object') return null;
  const cfg = d.config && typeof d.config === 'object' ? d.config : {};
  const html = String(d.ui_html || cfg.custom_ui_html || cfg.custom_ui_code || '');
  const theme = cfg.theme && typeof cfg.theme === 'object' ? cfg.theme : {};
  const blocks = puckBlocks(cfg);
  if (!html && !blocks.length && !cfg.name && !cfg.surface && !Object.keys(theme).length) return null;
  const backgroundImage = studioBackground(theme, html, blocks);
  const visible = html.trim().length > 10 || blocks.length > 0 || !!backgroundImage;
  const actions = puckHasSpendControls({ content: blocks }) || sourceHasWorkingPage(html);
  const rootProps = cfg.puck_data?.root?.props
    || (cfg.custom_ui_config && cfg.custom_ui_config.puck_data && cfg.custom_ui_config.puck_data.root?.props)
    || {};
  return {
    name: pageTitleFromConfig(cfg) || rootProps.title || cfg.name || '',
    description: cfg.description || '',
    marketId: cfg.market_id || cfg.marketId || theme?.market?.market_id || theme?.market?.marketId || '',
    resolutionMode: cfg.resolution_mode || cfg.resolutionMode || '',
    theme,
    html,
    blocks,
    visible,
    actions,
    surface: cfg.surface,
    // Saved Studio revision: above 0 only after a signed publish (owner rule allowlist).
    revision: Number(d.revision) || 0,
    backgroundImage,
    accent: theme.accentColor || rootProps.accentColor || '',
    root: coverRootOf(rootProps),
  };
}

// The page tokens a Coin cover card needs: colours and faces, read from fixed names only.
function coverRootOf(rootProps) {
  const out = {};
  for (const k of ['colorBackground', 'colorText', 'colorMuted', 'colorAccent', 'headingFace', 'title']) {
    if (typeof rootProps?.[k] === 'string' && rootProps[k]) out[k] = rootProps[k];
  }
  return out;
}

const STUDIO_CATALOG_CAP = 64;

function studioCatalogIds(covenants, eventIndex) {
  const flagged = [];
  const seen = new Set();
  const out = [];
  for (const id of STUDIO_PREFETCH_IDS) {
    if (!id || seen.has(id) || MARKET_PAIR_HIDDEN_TX.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  for (const c of covenants || []) {
    const id = bareTx(c && c.tx_id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (MARKET_PAIR_HIDDEN_TX.has(id)) continue;
    const projection = eventForCovenant(c, eventIndex);
    if (projection && !['active', 'awaiting_resolution'].includes(projection.publication_section)) {
      continue;
    }
    if (!(c.has_custom_ui || c.custom_ui_source === 'creator')) continue;
    const amount = Number(c.current_balance_kas ?? c.amount_kaspa) || 0;
    flagged.push({ id, amount, ts: Number(c.timestamp) || 0 });
  }
  flagged.sort((a, b) => b.amount - a.amount || b.ts - a.ts);
  const boards = [];
  for (const c of covenants || []) {
    const id = bareTx(c && c.tx_id);
    if (!id || !seen.has(id)) continue;
    const kind = `${c?.redeem_kind || ''} ${c?.covenant_type || ''}`.toLowerCase();
    if (/chess_clock|tictactoe_grid/.test(kind) && !out.includes(id) && !boards.includes(id)) boards.push(id);
  }
  for (const id of boards) {
    if (!out.includes(id)) out.push(id);
  }
  for (const row of flagged) {
    if (out.length >= STUDIO_CATALOG_CAP) break;
    if (out.includes(row.id)) continue;
    out.push(row.id);
  }
  return out;
}

// 2026-11-23 v4: Explore keeps no card snapshot. There is
// no session cache and no TTL for Studio pages: every visit reads every card's
// page fresh, in bounded batches, and the grid has a first-paint deadline.

function usePaidCreatorCovenants(network, paidKey) {
  const [rows, setRows] = useState([]);
  const [ready, setReady] = useState(false);
  const shownRef = useRef(false);
  useEffect(() => {
    if (paidKey === null) {
      if (!shownRef.current) setReady(false);
      return undefined;
    }
    const addrs = paidKey ? paidKey.split('\n').filter(Boolean) : [];
    if (!addrs.length) {
      setRows([]);
      setReady(true);
      shownRef.current = true;
      return undefined;
    }
    let stop = false;
    const controller = new AbortController();
    if (!shownRef.current) setReady(false);
    (async () => {
      const out = [];
      await Promise.all(addrs.map(async (addr) => {
        const params = new URLSearchParams({
          network,
          creator: addr,
          limit: '100',
        });
        const d = await fetchJsonTimed(apiUrl(`/covenants?${params}`), 5000, 2, controller.signal);
        const list = d && Array.isArray(d.covenants) ? d.covenants : [];
        out.push(...list);
      }));
      if (!stop) {
        setRows(out);
        setReady(true);
        shownRef.current = true;
      }
    })();
    return () => { stop = true; controller.abort(); };
  }, [network, paidKey]);
  return { rows, ready };
}

const NAMED_STUDIO_COVENANT_IDS = Object.freeze([...HOUSE_COVENANT_IDS]);
// (2026-11-25): the four early demo pages (Secret drop, Age capsule, Block score
// capsule, Keepsake) leave the Explore list. Their coins and their own /covenant/ pages stay.
const EXPLORE_RETIRED_DEMO_IDS = new Set([
  '725ffa3076d999dcf5521e2934f612b17a6be8ad09fafe6c86ddd2f9a33e9f2e',
  '27e3f6e4608125e798726322052a49ccbbc1d84d140ff3ef266269ae9b1ffec0',
  '092e63d24b0823859d9abadeb3ff7a03f064b0c3d848ae7df8e98caff6215fbf',
  '2b20f536627a7554be076f6bc81705fdfa8e61a4d0e5c708577be6a3e4b5ed22',
]);
// A row renders only once its creator is known, so a house row without
// creator_addr cannot flash as a card before its detail answers.
const isHouseRow = (row) => creatorPending(row) || isHouseCovenant(withResolvedCreator(row));
const fetchCovenantDetail = (id) => pacedFetch(apiUrl(`/covenants/${encodeURIComponent(id)}`), {}, { priority: 1, timeoutMs: 5000 })
  .then((r) => (r.ok ? r.json() : null))
  .then((d) => d?.covenant || null);

function coverTitleFromConfig(cfg) {
  const title = pageTitleFromConfig(cfg);
  if (title && !isGenericExploreTitle(title)) return title;
  return '';
}




function useStudioMarketRows(network, eventIndex) {
  const ids = useMemo(
    () => [].filter((id) => {
      if (MARKET_PAIR_HIDDEN_TX.has(id)) return false;
      return eventForCovenant({ tx_id: id }, eventIndex)?.publication_section === 'active';
    }),
    [eventIndex],
  );
  const [rows, setRows] = useState([]);
  useEffect(() => {
    let stop = false;
    (async () => {
      const out = [];
      await Promise.all(ids.map(async (id) => {
        const d = await fetchJsonTimed(apiUrl(`/covenants/${encodeURIComponent(id)}?network=${network}`), 5000, 2);
        const c = d && d.covenant;
        if (c && c.tx_id) out.push(c);
      }));
      if (!stop) setRows(out);
    })();
    return () => { stop = true; };
  }, [network, ids]);
  return rows;
}

function useStudioCatalog(covenants, eventIndex, seeded = {}) {
  const [map, setMap] = useState(() => ({ ...seeded }));
  const [settledKey, setSettledKey] = useState(null);
  const askedRef = useRef(new Set());
  const key = studioCatalogIds(covenants, eventIndex).join(',');
  const seededKey = Object.keys(seeded || {}).sort().join(',');
  useEffect(() => {
    if (!seededKey) return undefined;
    setMap((prev) => ({ ...prev, ...seeded }));
    return undefined;
  }, [seeded, seededKey]);
  useEffect(() => {
    const ids = key ? key.split(',').filter(Boolean) : [];
    const named = new Set(NAMED_STUDIO_COVENANT_IDS);
    // Read once per visit, never from storage: an id already read on this page
    // load is current, anything new is read now with the rest of its wave.
    const pending = ids.filter((id) => !named.has(id) && !askedRef.current.has(id));
    const controller = new AbortController();
    const { signal } = controller;
    // Keep only a small wave in the pacer. Retain completed IDs on pagination,
    // never mark a cancelled or throttled lookup as an answered page.
    (async () => {
      for (let i = 0; i < pending.length; i += 4) {
        const need = pending.slice(i, i + 4);
        const recs = {};
        await Promise.all(need.map(async (id) => {
          const d = await readStudioConfigByAlias(id, (path) => fetchJsonTimed(apiUrl(path), 5000, 2, signal));
          if (signal.aborted) return;
          recs[id] = d ? (parseStudioConfig(d) || { absent: true }) : { missing: true };
        }));
        if (signal.aborted) return;
        for (const id of need) if (!recs[id].missing) askedRef.current.add(id);
        setMap((prev) => ({ ...prev, ...recs }));
      }
      if (!signal.aborted) setSettledKey(key);
    })();
    return () => controller.abort();
  }, [key]);
  return useMemo(() => {
    const ids = key ? key.split(',').filter(Boolean) : [];
    const current = {};
    const prefer = (id) => {
      const fromMap = map[id];
      const fromSeed = seeded && seeded[id];
      const usable = (entry) => entry && !entry.missing && !entry.absent;
      if (usable(fromMap)) return fromMap;
      if (usable(fromSeed)) return fromSeed;
      return fromMap || fromSeed || null;
    };
    for (const id of ids) {
      const rec = prefer(id);
      if (rec) current[id] = rec;
    }
    for (const id of Object.keys(seeded || {})) {
      if (current[id]) continue;
      const rec = prefer(id);
      if (rec) current[id] = rec;
    }
    // Hidden from Object.entries so pool projection does not treat the queue
    // itself as a studio document.
    Object.defineProperty(current, 'queueKey', { value: key });
    // True once every Studio page this list needs has answered on this visit.
    Object.defineProperty(current, 'settled', { value: settledKey === key });
    // Named published sites are enough to partition Interactive. Extra configs
    // fill in behind first paint so a cold visit is not held on 80 paced reads.
    Object.defineProperty(current, 'ready', {
      value: STUDIO_PREFETCH_IDS.every((id) => !!(map[id] || (seeded && seeded[id]))),
    });
    return current;
  }, [key, map, seeded, settledKey]);
}

function catalogPreviewHtml(catalog, txId) {
  const id = bareTx(txId);
  const st = catalog && catalog[id];
  if (st && typeof st.html === 'string' && st.html.length > 10) return st.html;
  if (st && st.absent) return '';
  const queue = catalog && typeof catalog.queueKey === 'string' ? catalog.queueKey : '';
  if (queue.split(',').includes(id)) return undefined;
  return '';
}

function volumeFromPoolSpec(p, yes, no, white, black) {
  if (p.kind === 'seats') {
    if (p.white_address && p.black_address) {
      return { kind: 'seats', white, black, yes: white, no: black, total: white + black, white_label: p.white_label || 'White', black_label: p.black_label || 'Black' };
    }
    const tot = white || no || yes;
    const half = tot / 2;
    return { kind: 'seats', white: half, black: half, yes: half, no: half, total: tot, white_label: p.white_label || 'White', black_label: p.black_label || 'Black' };
  }
  return { kind: 'market', yes, no, total: yes + no, yes_label: p.yes_label || 'YES', no_label: p.no_label || 'NO' };
}

// eslint-disable-next-line react-refresh/only-export-components -- pure projection exported for the cold-load regression test
export function marketVolumesFromLiveBalances(pools, liveBalances) {
  const next = {};
  const read = (address) => {
    if (!address) return 0;
    const row = liveBalances[address];
    const kas = Number(row?.kas);
    return row?.status === 'ok' && Number.isFinite(kas) ? kas : null;
  };
  for (const [tx, p] of Object.entries(pools || {})) {
    if (p.kind === 'seats') {
      if (p.white_address && p.black_address) {
        const white = read(p.white_address);
        const black = read(p.black_address);
        if (white === null || black === null) continue;
        next[tx] = volumeFromPoolSpec(p, white, black, white, black);
      } else {
        if (!p.pot_address) continue;
        const total = read(p.pot_address);
        if (total === null) continue;
        next[tx] = volumeFromPoolSpec(p, total, 0, total, 0);
      }
      continue;
    }
    if (!p.yes_address && !p.no_address) continue;
    const yes = read(p.yes_address);
    const no = read(p.no_address);
    if (yes === null || no === null) continue;
    next[tx] = volumeFromPoolSpec(p, yes, no, yes, no);
  }
  return next;
}

// eslint-disable-next-line react-refresh/only-export-components -- co-export the actual discovery predicate so tests exercise production recognition
export const hasStudioUI = (covenant, catalog) => {
  if (!covenant) return false;
  if (isHiddenMarketPair(covenant, catalog)) return false;
  const id = bareTx(covenant.tx_id);
  const rec = catalog && id ? catalog[id] : null;
  // An empty catalog read is not proof the page is missing. List has_custom_ui
  // still means a published TERMINAL row, and that is enough to show the site.
  if (rec && rec.absent) {
    if (covenant.custom_ui_source === 'creator' || covenant.has_custom_ui === true) return true;
    return false;
  }
  // A signed terminal-config puck is the page. Indexer auto HTML is not.
  if (rec && !rec.missing && (rec.visible || rec.actions || rec.surface === 'puck' || rec.surface === 'code' || rec.name)) {
    return true;
  }
  // Detail/websocket rows carry the precise source. It must win over the broad
  // has_custom_ui boolean, which can also describe an indexer-generated page.
  if (covenant.custom_ui_source !== undefined) {
    return covenant.custom_ui_source === 'creator';
  }
  // List rows deliberately omit the page payload and compute this flag from published,
  // ownership-gated TERMINAL rows only. It is the authoritative lightweight signal.
  if (covenant.has_custom_ui !== undefined) return covenant.has_custom_ui === true;
  return false;
};
const EXPLORER_GRID = 'cvx.explorerGrid.v4';
void EXPLORER_GRID;
import TrustBadge from '../components/TrustBadge';
import CopyButton from '../components/CopyButton';

import { formatKasExact, relativeAge, truncateMiddle as truncMiddle } from '../lib/format.js';
import { isMainnet } from '../lib/network';
// ONE display name for every surface. See lib/covenantName.js for why this exists.
import { covenantDisplayName, hasHumanName, creatorConfig, pageTitleFromConfig } from '../lib/covenantName.js';
import { builtOnCovex, puckHasSpendControls, sourceHasWorkingPage } from '../lib/covenantOrigin.js';
import { fundingLabel } from '../lib/covenantFunding.js';
import { normalizeSearchTerm, covenantIdCandidates, looksLikeCovenantId, isScriptAddress } from '../lib/covenantId.js';
import { classifyDotk } from '../lib/dotkName.js';
import { isExploreNoise } from '../lib/exploreNoise.js';
import { GameTemplateCard, useTemplates } from '../components/ExploreCovenantGames.jsx'; // RAFFLE t70u
import { isRemovedPage, useRemovedPages } from '../lib/removedPages.js';

// Middle-truncate a long address/hash for a compact resolved-chip readout
// (kaspa:qpz2…n4uk5a) via the shared formatter, so the ellipsis and head/tail
// lengths match every other short-hash chip in the app.

// normalizeSearchTerm / covenantIdCandidates / looksLikeCovenantId live in
// lib/covenantId.js: the index stores covenant ids in BOTH shapes ('<hash>' and
// '<hash>:0'), the detail endpoint is an exact match, and this page is not the
// only surface that has to resolve one. See that file for the measurement.

// The per-card KAS figure is formatted by formatKasExact (lib/format.js): grouped,
// full precision, no K/M compaction. The card used to print 12.5K for a covenant whose
// own page printed 12,500, so two surfaces disagreed about one number. The hero snapshot
// card still formats through the band-locked lib/countUp.js helpers, so its count-up
// never switches compaction band mid-animation.

// Tier ORDERING only. This surface holds no tier colour of its own: the tier mark on a
// card reads TIER_MARK from the canonical lib/tierPalette.js, which is now a text colour
// and nothing else. The per-tier gradient, coloured card border and glow that used to
// live here are gone in both themes: on white they rendered as candy washes across the
// top third of every paid card, sitting next to the enforcement palette, which is the
// one colour system in this product that means something.

// CATEGORY_QUERY (covenant-type q terms) moved to lib/explorerQuery.js so the
// list-URL assembly is pure and unit-tested; the exact stored categories
// ('P2SH Commitments' and the inscription protocols) route through the
// server-side category= filter there instead.

// The longest the grid waits for every card read before it renders what it has.
const CARDS_READY_CAP_MS = 8000;
const PAGE_SIZE = 60;

// OVER-FETCH MARGIN. The server does not know about two filters this page applies
// afterwards: inscription artifacts are not covenants, and neither is anything from
// before the Toccata fork made covenant opcodes valid (a row with no DAA score of
// its own cannot clear that floor). Asking for exactly PAGE_SIZE therefore rendered
// a SHORT page whenever the top of the list happened to contain rows those filters
// drop, and because the chain keeps indexing, which rows sit at the top changes
// between reloads: measured 57, 60, 57 on consecutive refreshes of the live site.
//
// Fetching a margin above the page size means the filters have something to consume,
// so a full 60 survives. The margin is not a guess at the drop rate: whatever
// survives is sliced to PAGE_SIZE, and paging advances by the RAW rows consumed to
// produce that slice, so nothing is skipped and nothing is shown twice.
const FETCH_MARGIN = 40;
const FETCH_LIMIT = PAGE_SIZE + FETCH_MARGIN;

// Leaf count-up span for the live snapshot band: the animation frames live in
// THIS component, so a mid-sweep number re-renders one <span>, never the card
// (or the page) around it. The band is locked from the final target and the
// minWidth is derived from the FINAL string, so the row cannot reflow while the
// value is mid-flight. Under renderToStaticMarkup / reduced motion the hook
// returns the exact target immediately (see lib/useSmoothCount.js).
function exactCount(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return EMPTY_MARK;
  return Math.round(v).toLocaleString('en-US');
}

// 2026-11-23 v4: the hero no longer shows the
// locked KAS figure or the funded-lock count. The first screen is the hook, the
// headline, and the live sites peeking in under it.

// The hero "Network snapshot" card: sits on the narrow track of the golden hero
// split (and full-width when it stacks below the copy on mobile). The deploy-time
// funded total is the headline figure, with the covenant and featured counts as
// rows beneath. Solid surface + a faint brand wash so the DAG backdrop does not
// bleed through; light/dark safe.
// HONESTY: the figures are archival deploy-time aggregates, so the header must
// not claim "live" and must not pulse (no infinite glow loops): static dot,
// "Network snapshot" label, "deploy-time snapshot" caption.
// Exported (named) so the render gate can mount it directly; the page mounts the
// memoized wrapper below so balance-resolution re-renders never touch the card.
export function LiveSnapshotCard({ stats }) {
  const kasText = stats?.holding_sompi == null ? null : formatHoldingKas(stats.holding_sompi);
  const row = (caption, value, field) => (
    <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
      <span className="text-[10px] font-mono uppercase tracking-[0.16em] text-gray-400 light:text-slate-500" title={field}>{caption}</span>
      <span className="text-base font-black tabular-nums text-white light:text-slate-900">{value == null ? <span className="text-white/40 light:text-slate-500">{EMPTY_MARK}</span> : value}</span>
    </div>
  );
  return (
    <div className="hover-lift relative overflow-hidden rounded-2xl border border-white/10 light:border-slate-200 bg-gradient-to-br from-[var(--ds-surface-2)]/90 to-[var(--ds-surface-2)]/70 light:from-white light:to-slate-50 shadow-ambient">
      <div className="relative flex items-center gap-2 px-5 pt-4 pb-3 border-b border-white/[0.06] light:border-slate-200">
        <span className="text-[10px] font-mono uppercase tracking-[0.18em] text-white/55 light:text-slate-500">Locked on Kaspa</span>
      </div>
      <div className="relative px-5 py-5">
        <div className="text-[10px] font-mono uppercase tracking-[0.18em] text-gray-400 light:text-slate-500 mb-1.5" title="holding_sompi">Locked now</div>
        <div className="inline-flex items-baseline gap-1.5 leading-none">
          {kasText == null ? (
            <span className="text-4xl md:text-5xl font-black tabular-nums text-white/40 light:text-slate-500">{EMPTY_MARK}</span>
          ) : (
            <span className="whitespace-nowrap font-black tabular-nums text-white light:text-slate-900 text-[clamp(1.5rem,3vw,2.25rem)]">{kasText}</span>
          )}
        </div>
        <div className="mt-1.5 mb-5 text-[10px] font-mono uppercase tracking-[0.14em] text-white/35 light:text-slate-600">
          KAS
        </div>
        <div className="rounded-xl border border-white/[0.07] light:border-slate-200 divide-y divide-white/[0.06] light:divide-slate-200 bg-white/[0.02] light:bg-white/70">
          {row('Funded', stats?.holding_count == null ? null : exactCount(stats.holding_count), 'holding_count')}
        </div>
      </div>
    </div>
  );
}

// Memoized mount: stats/netLabel/network change rarely, so the ~per-address
// balance-resolution re-renders of Explorer skip the card subtree entirely.
// LiveSnapshotCard stays exported for the render gate; the hero now renders
// HeroStats instead of mounting the card (owner directive 2026-08-13).

// Lightweight load-time entrance: each card fades + rises 12px, staggered. Drop-in layer
// around the grid only - it never touches card internals, so the CovenantCard hover-lift
// still works. Disabled under prefers-reduced-motion.
// The stagger/rise animation values now live in AnimatedStaggerGrid (loaded lazily through
// MotionStaggerGrid) so framer-motion stays out of the homepage entry chunk.

// THE ONE EMPTY STATE THAT CARRIES A WAY OUT. A reader who filtered their way to
// zero results needs the filter reset, and it used to live in a branch gated on
// covenants.length > 0, so the case that needed it most (the server returned
// nothing at all) rendered the global "no covenants exist yet" panel instead, with
// no reset button anywhere on the page. One component, mounted by every filtered
// zero: a server zero, and a page of rows this explorer cannot show as covenants.
function FilteredEmptyState({ headline, body, onClear, secondary }) {
  return (
    <div className="relative glass-panel rounded-2xl px-6 py-12 text-center overflow-hidden">
      <p className="relative z-10 text-lg font-semibold text-white light:text-slate-900 mb-1">{headline}</p>
      <p className="relative z-10 text-sm text-gray-300 light:text-slate-600 mb-5 max-w-xl mx-auto leading-relaxed">{body}</p>
      <div className="relative z-10 flex flex-wrap items-center justify-center gap-3">
        <Button asChild>
          <Link to="/sandbox">Build a covenant</Link>
        </Button>
        {secondary}
        <button
          type="button"
          onClick={onClear}
          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl border border-white/15 light:border-slate-300 bg-white/[0.03] light:bg-white text-white/85 light:text-slate-700 font-semibold text-sm hover:border-white/30 light:hover:border-slate-400 hover:bg-white/[0.06] light:hover:bg-slate-50 hover:text-white light:hover:text-slate-900 transition-[color,background-color,border-color,box-shadow] duration-150"
        >
          Clear filters
        </button>
      </div>
    </div>
  );
}


export default function Explorer({ exploreOnly = false } = {}) {
  const tipDaa = useMainnetTipDaa();
  const { address } = useWallet();
  const navigate = useNavigate();
  const prefersReduced = usePrefersReducedMotion();
  const [covenants, setCovenants] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  // Bumped by the error-panel "Try again" button to re-run the covenant-list fetch effect.
  const [reloadKey, setReloadKey] = useState(0);

  const firstScreenRef = useRef(null);
  useLayoutEffect(() => {
    const section = firstScreenRef.current;
    if (!section) return undefined;
    let frame = 0;
    const fit = () => {
      const viewport = window.innerHeight || document.documentElement.clientHeight || 0;
      const top = section.getBoundingClientRect().top + window.scrollY;
      const next = Math.max(240, Math.ceil(viewport - top));
      const px = `${next}px`;
      if (section.style.minHeight !== px) section.style.minHeight = px;
      if (section.style.height !== px) section.style.height = px;
      if (section.style.maxHeight !== px) section.style.maxHeight = px;
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    };
    // Measure the first screen before paint. Coalesce subsequent resizes.
    fit();
    window.addEventListener('resize', schedule);
    if (window.visualViewport) window.visualViewport.addEventListener('resize', schedule);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
    const notice = document.querySelector('[data-welcome-notice]');
    if (notice && observer) observer.observe(notice);
    const shell = section.closest('.pt-site-header');
    if (shell && observer) observer.observe(shell);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', schedule);
      if (window.visualViewport) window.visualViewport.removeEventListener('resize', schedule);
      if (observer) observer.disconnect();
    };
  }, []);

  const [activeTab, setActiveTab] = useState('explore');
  const [searchQuery, setSearchQuery] = useState('');
  // Dedicated "search by creator address" affordance: routes to the AddressPortfolio page
  // (/address/:addr), which is otherwise only reachable by typing a URL directly.
  const [creatorAddr, setCreatorAddr] = useState('');
  const searchInputRef = useRef(null);
  const covenantsRef = useRef([]);
  const listedRef = useRef([]);
  const studioCatalogRef = useRef({});
  const handleSearchRef = useRef(null);

  // Open the per-address portfolio for a creator/owner address. Trims and normalizes a pasted
  // value (accepts a bare address or one wrapped by spaces); a missing prefix still routes (the
  // AddressPortfolio page handles validation + lookup).
  const openCreatorPortfolio = useCallback((e) => {
    if (e?.preventDefault) e.preventDefault();
    const addr = (creatorAddr || '').trim();
    if (!addr) return;
    navigate(`/address/${encodeURIComponent(addr)}`);
  }, [creatorAddr, navigate]);
  const [searchResults, setSearchResults] = useState(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState(null);
  // Shown when a.kas or.k name resolves to an address. The caption says which
  // service answered, and a subname says the address is the parent's entry.
  const [resolvedChip, setResolvedChip] = useState(null);
  // Latched true once every card on the first page can render together.
  const [cardsShown, setCardsShown] = useState(false);
  // Default view is ALL FUNDED (owner directive 2026-08-13, reversing 2026-08-12's
  // verified-only default): every covenant currently holding value on-chain renders,
  // each carrying its real category on the card, and the "Verified only" option
  // narrows to classified rows for visitors who want that. The 2026-08-12 default
  // left the first screen showing 2 cards out of a 2,251-row set, which read as a
  // broken index, not curation.
  const [includeRaw, setIncludeRaw] = useState(false);
  // The holding-funds list is two server partitions, not one mixed grid.
  // interactive: the redeem script is on record and the covenant is unspent.
  // indexed: the output is on record here and the script is not.
  const [covenantClass, setCovenantClass] = useState('all');
  // Which catalog is on screen. One category at a time: Interactive or Indexed.
  const [shownClass, setShownClass] = useState('interactive');
  const [, setInteractiveRows] = useState([]);
  const [indexedRows, setIndexedRows] = useState([]);
  const [interactiveTotal, setInteractiveTotal] = useState(0);
  const [indexedTotal, setIndexedTotal] = useState(0);
  const [interactiveOffset, setInteractiveOffset] = useState(0);
  const [indexedOffset, setIndexedOffset] = useState(0);
  const [interactiveHasMore, setInteractiveHasMore] = useState(false);
  const [indexedHasMore, setIndexedHasMore] = useState(false);
  const [showSpent, setShowSpent] = useState(false);
  // Server-side list controls. sortBy drives the whitelisted sort= param
  // ('tier' = the server default = today's exact order, so it emits nothing).
  // showSpentHistory switches the list to the server-indexed spent set
  // (state=spent): 15k+ historical rows on mainnet, so it MUST paginate
  // server-side; the live-balance spent-detection below stays exactly as is
  // for the active view.
  const [sortBy, setSortBy] = useState('tier');
  const [showSpentHistory, setShowSpentHistory] = useState(false);
  // Total for the CURRENT list view (active or spent history). Kept separate
  // from stats.total so the Network snapshot card never shows the spent count.
  const [listTotal, setListTotal] = useState(0);
  const [studioMarkets, setStudioMarkets] = useState([]);
  const [placementByAddress, setPlacementByAddress] = useState({});
  const [studioMarketsStale, setStudioMarketsStale] = useState(false);
  const [marketCatalogueRows, setMarketCatalogueRows] = useState([]);
  const [marketCatalogueVerified, setMarketCatalogueVerified] = useState(false);
  // R4-G10: Explore no longer reads the retired market catalogue or event
  // index. Only user-published covenants are listed (owner rule t55u).
  const [eventIndex] = useState(() => buildReviewedEventIndex([]));
  const [kaspaNetwork, setKaspaNetwork] = useState(() => getCurrentNetwork());
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const { error: templatesError, loading: templatesLoading } = useTemplates();
  // 2026-11-30 Explore v4: the server allowlist, read fresh on every visit.
  const exploreEvents = useExploreEvents();
  const creatorEvents = useCreatorEvents();
  const removedPages = useRemovedPages();
  // CLEAR MEANS CLEAR. This button appears only in the empty state, so every control
  // that can PRODUCE that empty state has to be part of the reset or the button looks
  // dead: it used to clear the category, the search and the panel, but left `sortBy`
  // and the spent-history view alone. Sorting by Oldest is exactly what emptied the
  // list (the oldest mainnet rows are all pre-Toccata and unservable), so a user hit
  // Clear filters, watched nothing change, and was right to call it broken.
  const resetFilters = useCallback(() => {
    setSearchQuery('');
    setSearchResults(null);
    setSearchError(null);
    setActiveTab('explore');
    setSortBy('tier');          // the default order
    setShowSpentHistory(false); // back to the live view
    setIncludeRaw(false);
    setCovenantClass('all');
    setShownClass('interactive');
  }, []);
  // The guided tour was removed outright (owner directive 2026-08-13): the product
  // is simpler now - write a covenant in SilverScript, compile it, add a resolver
  // or proof declaration, build its page, claim with your own wallet.

  useEffect(() => {
    const handler = (e) => {
      setKaspaNetwork(typeof e.detail === 'string' ? e.detail : getCurrentNetwork());
    };
    window.addEventListener('kaspa-network-change', handler);
    return () => window.removeEventListener('kaspa-network-change', handler);
  }, []);

  // Switch the active network using the same mechanism as the header picker
  // (localStorage + the 'kaspa-network-change' CustomEvent that WalletContext,
  // Stats and LiveStatus all listen on). Returns the network actually selected.
  const switchNetwork = useCallback((next) => {
    if (!next || next === kaspaNetwork) return kaspaNetwork;
    try { localStorage.setItem('kaspaNetwork', next); } catch { /* private mode */ }
    window.dispatchEvent(new CustomEvent('kaspa-network-change', { detail: next }));
    setKaspaNetwork(next);
    return next;
  }, [kaspaNetwork]);

  // Query assembly lives in lib/explorerQuery.js (pure + unit-tested): legacy
  // categories keep their q= terms and the enriched archival categories use the
  // exact server-side category= filter.
  // The default view requests state=funded: the chain-verified covenants that
  // hold value RIGHT NOW. The old default ('active') was the is_active=1
  // archival set ordered by frozen deploy-time amount; on mainnet its first
  // funded row sat thousands of rows deep, so every visible page was verified
  // empty and the grid rendered as all-spent (the 2026-08-08 "there are never
  // any live covenants" bug). include_raw semantics are unchanged: the backend
  // curates to covenants with real metadata by default and "Show all" reveals
  // bare P2SH commitments.
  const buildListUrl = useCallback((off) => apiUrl(`/covenants?${buildCovenantListParams({
    network: kaspaNetwork,
    limit: FETCH_LIMIT,
    offset: off,
    category: 'All',
    includeRaw,
    sort: sortBy,
    state: showSpentHistory ? 'spent' : 'funded',
    covenantClass,
  })}`), [kaspaNetwork, includeRaw, sortBy, showSpentHistory, covenantClass]);

  // A class-specific page of the same filters. The two holding-funds sections
  // each ask the server for their own partition so the 24 interactive covenants
  // are not buried inside thousands of indexed rows.
  const sectionUrl = useCallback((klass, off) => apiUrl(`/covenants?${buildCovenantListParams({
    network: kaspaNetwork,
    limit: FETCH_LIMIT,
    offset: off,
    category: 'All',
    // Interactive already means a redeem is on file. include_raw is required here
    // so a Studio-published EXPLORER lock is not dropped by genuine_only (crawler
    // type p2sh-commitment). Unpublished opaque commitments are still filtered
    // client-side. "Show all" remains the includeRaw toggle for indexed rows.
    includeRaw: includeRaw || klass === 'interactive',
    sort: sortBy,
    state: 'funded',
    covenantClass: klass,
  })}`), [kaspaNetwork, includeRaw, sortBy]);

  const pageReads = useRef(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional state sync/reset inside this effect (data-fetch loading reset, dependency-change reset, or external-event handler); React Compiler perf advisory, not a render-loop bug; tests cover the behavior
    setLoading(true);
    setError(null);
    setOffset(0);
    setLoadingMore(false);
    const controller = new AbortController();
    pageReads.current = controller;
    const { signal } = controller;
    const failed = (err) => {
      if (signal.aborted) return;
      setError(readErrorMessage(err));
      setLoading(false);
    };
    const acceptPage = (data) => {
      if (signal.aborted) return null;
      const { error: respError, covenants: list, total } = readCovenantsResponse(data);
      if (respError) {
        // A 200 carrying {error} is a backend failure, NOT an empty network. Surface it
        // honestly instead of rendering the "no covenants yet" state over a hidden error.
        setError(respError);
        setCovenants([]);
        setInteractiveRows([]);
        setIndexedRows([]);
        setLoading(false);
        return null;
      }
      return { list, total };
    };
    if (showSpentHistory) {
      pacedFetch(buildListUrl(0), { signal }, { priority: 0 })
        .then(explorerJson)
        .then(data => {
          const page = acceptPage(data);
          if (!page) return;
          setCovenants(page.list);
          setListTotal(page.total || page.list.length);
          setHasMore(page.total > page.list.length);
          setLoading(false);
        })
        .catch(failed);
      return () => controller.abort();
    }
    pacedFetch(sectionUrl('interactive', 0), { signal }, { priority: 0 })
      .then(explorerJson)
      .then((interactiveData) => {
        const interactivePage = acceptPage(interactiveData);
        if (!interactivePage) return;
        setInteractiveRows(interactivePage.list);
        setIndexedRows([]);
        setInteractiveTotal(interactivePage.total);
        setIndexedTotal(0);
        setInteractiveOffset(0);
        setIndexedOffset(0);
        setInteractiveHasMore(interactivePage.total > interactivePage.list.length);
        setIndexedHasMore(false);
        setCovenants(interactivePage.list);
        setListTotal(interactivePage.total || interactivePage.list.length);
        setHasMore(false);
        setLoading(false);
      })
      .catch(failed);
    return () => controller.abort();
  }, [kaspaNetwork, buildListUrl, sectionUrl, reloadKey, showSpentHistory]);

  // Realtime: new covenants stream in over the websocket as the chain is indexed. Prepend them to
  // the top of the grid and bump the live count, so the explorer updates without a page refresh.
  useEffect(() => {
    if (showSpentHistory) return; // a newly discovered covenant is active, never history
    const controller = new AbortController();
    let ws; let mounted = true;
    try {
      ws = new WebSocket(wsUrl('/ws'));
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          const d = msg?.data;
          if (!mounted || !d || d.event_type !== 'covenant_discovered') return;
          if (d.network && d.network !== kaspaNetwork) return;
          // The stream event is a slim announcement (no address, no balance
          // fields), and rendering it raw put "Address not indexed" on every
          // fresh card. Insert the full indexed row instead: fetch the detail
          // the crawler just wrote and fall back to the slim shape only if
          // that fetch fails, so the live tick never goes missing entirely.
          const slim = {
            tx_id: d.covenant_id,
            covenant_type: d.detail || 'p2sh-commitment',
            category: 'P2SH Commitments',
            amount_kaspa: d.amount_kaspa || 0,
            network: d.network || kaspaNetwork,
            verified_tier: 'EXPLORER',
            timestamp: d.timestamp || Math.floor(Date.now() / 1000),
            description: '',
            _isNew: true,
          };
          const insertInto = (setter) => (cov) => setter((prev) => {
            if (!cov.tx_id) return prev;
            const existing = prev.find((c) => c.tx_id === cov.tx_id);
            if (existing && existing.address && !cov.address) return prev;
            return [cov, ...prev.filter((c) => c.tx_id !== cov.tx_id)].slice(0, 240);
          });
          const insert = (cov) => {
            insertInto(setCovenants)(cov);
            insertInto(cov.interactive ? setInteractiveRows : setIndexedRows)(cov);
          };
          if (d.covenant_id) {
            pacedFetch(apiUrl(`/covenants/${encodeURIComponent(d.covenant_id)}?network=${kaspaNetwork}`), { signal: controller.signal }, { priority: 2 })
              .then((r) => (r.ok ? r.json() : null))
              .then((full) => {
                const row = full && (full.covenant || full);
                if (mounted && row && row.tx_id) insert({ ...row, _isNew: true });
                else if (mounted) insert(slim);
              })
              .catch(() => { if (mounted) insert(slim); });
          }
          // The row joins the list. The scoreboard counts stay the last payload:
          // a local +1 would disagree with indexed_count until the next fetch.
        } catch { /* ignore non-JSON frames */ }
      };
    } catch { /* ws unavailable; the page-load fetch still shows recent covenants */ }
    return () => { mounted = false; controller.abort(); try { ws && ws.close(); } catch { /* non-fatal: ws already closed */ } };
  }, [kaspaNetwork, showSpentHistory]);

  // Every fetched covenant is already on screen, so the scroll sentinel has one job:
  // fetch the next batch and append it. There is no longer a reveal step, because
  // there is nothing held back to reveal.
  const loadMore = useCallback(() => {
    if (!hasMore || loadingMore) return;
    const nextOffset = offset + FETCH_LIMIT;
    const signal = pageReads.current?.signal;
    setLoadingMore(true);
    pacedFetch(buildListUrl(nextOffset), { signal }, { priority: 0 })
      .then(explorerJson)
      .then(data => {
        if (signal?.aborted) return;
        const more = (Array.isArray(data.covenants) ? data.covenants : []);
        setCovenants(prev => {
          const seen = new Set(prev.map(c => c.tx_id));
          return [...prev, ...more.filter(c => !seen.has(c.tx_id))];
        });
        setOffset(nextOffset);
        setHasMore((data.total || 0) > nextOffset + more.length);
      })
      .catch((err) => { if (!signal?.aborted) setError(readErrorMessage(err)); })
      .finally(() => { if (!signal?.aborted) setLoadingMore(false); });
  }, [offset, buildListUrl, hasMore, loadingMore]);

  const loadMoreSection = useCallback((klass) => {
    const isInteractive = klass === 'interactive';
    const moreReady = isInteractive ? interactiveHasMore : indexedHasMore;
    if (!moreReady || loadingMore) return;
    const currentOffset = isInteractive ? interactiveOffset : indexedOffset;
    const nextOffset = currentOffset + FETCH_LIMIT;
    const signal = pageReads.current?.signal;
    setLoadingMore(true);
    pacedFetch(sectionUrl(klass, nextOffset), { signal }, { priority: 0 })
      .then(explorerJson)
      .then(data => {
        if (signal?.aborted) return;
        const more = Array.isArray(data.covenants) ? data.covenants : [];
        const append = (prev) => {
          const seen = new Set(prev.map(c => c.tx_id));
          return [...prev, ...more.filter(c => !seen.has(c.tx_id))];
        };
        if (isInteractive) {
          setInteractiveRows(append);
          setInteractiveOffset(nextOffset);
          setInteractiveHasMore((data.total || 0) > nextOffset + more.length);
        } else {
          setIndexedRows(append);
          setIndexedOffset(nextOffset);
          setIndexedHasMore((data.total || 0) > nextOffset + more.length);
        }
        setCovenants(append);
      })
      .catch((err) => { if (!signal?.aborted) setError(readErrorMessage(err)); })
      .finally(() => { if (!signal?.aborted) setLoadingMore(false); });
  }, [interactiveHasMore, indexedHasMore, interactiveOffset, indexedOffset, loadingMore, sectionUrl]);

  // Run the creator-address search path for a given address, on a given network.
  // Shared by the raw-address branch and the KNS-resolved-owner branch.
  const searchGeneration = useRef(0);
  const searchRead = useRef(null);
  useEffect(() => () => { ++searchGeneration.current; searchRead.current?.abort(); }, []);
  const runWalletSearch = useCallback((addr, net) => {
    const generation = searchGeneration.current;
    const signal = searchRead.current?.signal;
    pacedFetch(apiUrl(`/covenants?network=${net}&creator=${encodeURIComponent(addr)}&limit=200`), { signal }, { priority: 0 })
      .then(explorerJson)
      .then(d => {
        if (generation !== searchGeneration.current) return;
        const matches = Array.isArray(d.covenants) ? d.covenants : [];
        setSearchResults({ type: 'wallet', query: addr, data: matches });
        if (matches.length === 0) setSearchError(`No covenants found for wallet: ${truncMiddle(addr, 18, 6)}`);
        setSearchLoading(false);
      })
      .catch(err => {
          if (generation !== searchGeneration.current) return;
          setSearchError(`Search failed: ${err.message}`); setSearchLoading(false); });
  }, []);

  const handleSearch = useCallback((e, overrideTerm) => {
    if (e?.preventDefault) e.preventDefault();
    // Accept a pasted explorer URL or a bare 64-hex txid, not just clean queries.
    const q = normalizeSearchTerm(typeof overrideTerm === 'string' ? overrideTerm : searchQuery);
    if (!q) return;
    const generation = ++searchGeneration.current;
    searchRead.current?.abort();
    searchRead.current = new AbortController();
    const { signal } = searchRead.current;
    setSearchLoading(true); setSearchError(null); setSearchResults(null); setResolvedChip(null);

    // Covex displays Kaspa mainnet only. A pasted testnet (kaspatest:) address has no results
    // here, so say so honestly instead of switching the whole app to a testnet.
    let net = kaspaNetwork;
    if (q.startsWith('kaspatest:')) {
      setSearchError('Covex is on Kaspa. That address is not a Kaspa address, so it has no results here.');
      setSearchLoading(false);
      return;
    }
    if (q.startsWith('kaspa:') && kaspaNetwork !== 'mainnet') {
      net = switchNetwork('mainnet');
    }

    //.kas (KNS) and.k (dotk) both resolve through the same-origin /resolve route,
    // then the existing creator-address search runs for that owner. A subname uses
    // the parent owner's entry and says so. A spelling the name rules refuse is
    // explained here and is not searched as a keyword. Nothing in this branch sends
    // KAS or registers a name.
    //
    // KNS names are registered on MAINNET, so a resolve against the default network
    // (testnet-12) returns resolved:false and the backend never sends a network_hint.
    // Recovery: when the current-network resolve fails and we are not already on
    // mainnet, retry the resolve on mainnet and use that. Only error if mainnet also
    // fails. The optional network_hint is still honored when present..k is mainnet
    // only, so it does not retry on another network.
    const dotkTry = classifyDotk(q);
    const isKasName = q.toLowerCase().endsWith('.kas') && q.length > 4;
    if (isKasName || dotkTry) {
      if (dotkTry && !dotkTry.ok) {
        setSearchError(dotkTry.reason);
        setSearchLoading(false);
        return;
      }
      const asked = dotkTry ? dotkTry.display : q;
      const resolveOn = (resolveNet) =>
        pacedFetch(apiUrl(`/resolve/${encodeURIComponent(asked)}?network=${resolveNet}`), { signal }, { priority: 0 })
          .then((r) => explorerJson(r, true));

      const chipFrom = (d) => {
        const sub = d?.dotk?.kind === 'subname';
        return {
          name: d?.dotk?.name || asked,
          address: d.address,
          caption: sub
            ? `set by the owner of ${d.dotk.parent}.k`
            : (d?.type === 'dotk' ? '.k owner' : 'KNS owner'),
          note: sub ? (d.note || 'This address is the parent owner\'s entry for the label. The chain does not prove that entry.') : '',
        };
      };

      const miss = (d, tried) => {
        if (dotkTry) {
          if (d && d.type === 'dotk' && d.note) return d.note;
          return `No .k owner found for ${asked}.`;
        }
        return `No KNS owner found for ${asked} on ${tried}`;
      };

      resolveOn(net)
        .then(d => {
          if (generation !== searchGeneration.current) return;
          // Honor an explicit network_hint when the backend supplies one.
          let searchNet = net;
          if (d && d.network_hint === 'mainnet' && net !== 'mainnet') searchNet = switchNetwork('mainnet');
          // Mainnet-only site: never switch to a testnet on a network_hint.

          if (d && d.resolved && d.address) {
            setResolvedChip(chipFrom(d));
            runWalletSearch(d.address, searchNet);
            return;
          }

          // Failed on the current network. KNS lives on mainnet, so retry there
          // (unless we already tried mainnet)..k does not have a second network.
          if (!dotkTry && net !== 'mainnet' && searchNet !== 'mainnet') {
            return resolveOn('mainnet').then(dm => {
          if (generation !== searchGeneration.current) return;

              if (dm && dm.resolved && dm.address) {
                const mainNet = switchNetwork('mainnet');
                setResolvedChip(chipFrom(dm));
                runWalletSearch(dm.address, mainNet);
              } else {
                setSearchError(`No KNS owner found for ${asked} on ${net} or mainnet`);
                setSearchLoading(false);
              }
            });
          }

          setSearchError(miss(d, searchNet));
          setSearchLoading(false);
        })
        .catch(() => {
          if (generation !== searchGeneration.current) return;

          setSearchError(dotkTry ? `Could not reach the .k resolver for ${asked}` : `Could not reach the KNS resolver for ${asked}`);
          setSearchLoading(false);
        });
      return;
    }

    // Keyword search across type, description, category, Studio page titles, and
    // simple visitor words (raffle, night, courier). The list endpoint cannot see
    // terminal-config names, so matching published sites are fetched by id too.
    const runKeywordSearch = (term, { idFallback = false, scriptAddress = false } = {}) => {
      const pool = (listedRef.current && listedRef.current.length)
        ? listedRef.current
        : (covenantsRef.current || []);
      const stemPool = pool === covenantsRef.current
        ? pool
        : [...pool, ...(covenantsRef.current || [])];
      const expanded = expandSearchQuery(term, kindStemsFromRows(stemPool));
      const extraIds = [...new Set([
        ...catalogIdsMatching(studioCatalogRef.current, term),
      ])].slice(0, 12);
      const localHits = pool.filter((c) => rowMatchesSearch(c, studioCatalogRef.current, term));
      const standing = [];
      const extraFetches = extraIds.map((id) => pacedFetch(apiUrl(`/covenants/${encodeURIComponent(id)}`), { signal }, { priority: 0 })
        .then((r) => (r.ok ? r.json() : {}))
        .then((d) => d.covenant || null)
        .catch(() => null));
      return Promise.all([
        pacedFetch(apiUrl(`/covenants?network=${net}&q=${encodeURIComponent(expanded)}&limit=100`), { signal }, { priority: 0 }).then(explorerJson),
        ...extraFetches,
      ])
        .then(([d, ...extra]) => {
          if (generation !== searchGeneration.current) return;
          const merged = mergeSearchRows(localHits, extra.filter(Boolean), Array.isArray(d.covenants) ? d.covenants : [])
            .filter((row) => !isOutdatedSearchId(row?.tx_id) && !HOUSE_COVENANT_IDS.has(bareTx(row?.tx_id)) && !isHouseRow(row));
          const matches = rankSearchRows(merged, studioCatalogRef.current, term);
          setSearchResults({ type: 'keyword', query: term, data: matches, standing });
          if (matches.length === 0 && standing.length === 0) {
            if (scriptAddress) setSearchError(`No covenant indexed at address: ${truncMiddle(term, 18, 6)}`);
            else if (idFallback) setSearchError(`No covenant found for TXID: ${term.slice(0, 16)}...`);
            else setSearchError(`No covenants match "${term.slice(0, 30)}"`);
          }
          setSearchLoading(false);
        })
        .catch((err) => {
          if (generation !== searchGeneration.current) return;
          setSearchError(`Search failed: ${err.message}`); setSearchLoading(false); });
    };

    // A Kaspa address carries a ':' in its prefix (kaspatest:/kaspa:), so detect the
    // address FIRST; only a non-address string is a covenant id.
    const isWalletAddr = q.startsWith('kaspatest:') || q.startsWith('kaspa:');
    const isTxId = !isWalletAddr && looksLikeCovenantId(q);
    // A COVENANT'S OWN ADDRESS IS NOT A CREATOR WALLET, AND THE CARD HANDS IT OUT.
    // The copy button on an explorer card copies the covenant's P2SH script address,
    // and pasting it straight back into this box answered "No covenants found for
    // wallet". Not a near miss: the address branch queries creator=, which matches
    // creator_addr, and the indexer only ever writes a P2PK wallet there, so a script
    // address could not match one row of the table. It is the `address` column that
    // holds that string, and the list endpoint's q= already searches it.
    const isCovenantAddr = isWalletAddr && isScriptAddress(q);
    if (isTxId) {
      // TRY EVERY ID SHAPE, NEVER GUESS ONE. /covenants/<id> is an exact match and
      // the index stores both '<hash>' and '<hash>:0'; this page used to rewrite a
      // bare hash to '<hash>:0' and query only that, which 404d for roughly 96% of
      // live covenants (a covenant rendered as a card on the same screen could not
      // be found by its own txid). Candidates are tried in order, the user's own
      // spelling first, and only when all of them miss do we fall back to the
      // keyword search that matches tx_id substrings.
      const candidates = covenantIdCandidates(q);
      const tryNext = (i) => {
        if (i >= candidates.length) return runKeywordSearch(q, { idFallback: true });
        return pacedFetch(apiUrl(`/covenants/${encodeURIComponent(candidates[i])}`), { signal }, { priority: 0 })
          .then((r) => explorerJson(r, true))
          .then(d => {
            if (generation !== searchGeneration.current) return;
            if (!d.covenant) return tryNext(i + 1);
            setSearchResults({ type: 'covenant', data: [d.covenant], query: q });
            setSearchLoading(false);
            return undefined;
          });
      };
      tryNext(0).catch(err => {
          if (generation !== searchGeneration.current) return;
          setSearchError(`Search failed: ${err.message}`); setSearchLoading(false); });
    } else if (isCovenantAddr) {
      runKeywordSearch(q, { scriptAddress: true });
    } else if (isWalletAddr) {
      runWalletSearch(q, net);
    } else {
      runKeywordSearch(q);
    }
  }, [searchQuery, kaspaNetwork, switchNetwork, runWalletSearch]);
  handleSearchRef.current = handleSearch;

  useEffect(() => {
    const raw = searchQuery.trim();
    if (!raw) {
      searchRead.current?.abort();
      setSearchLoading(false);
      setSearchResults(null);
      setSearchError(null);
      setResolvedChip(null);
      if (activeTab === 'search') setActiveTab('explore');
      return undefined;
    }
    if (!isLiveKeywordQuery(raw)) return undefined;
    setActiveTab('search');
    const timer = window.setTimeout(() => {
      handleSearchRef.current?.(null, raw);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  // Catalog membership chooses a card's presentation, never its placement priority.
  // Sort the surviving active rows once, after current balances are available.
  const pageCreatorKey = [...new Set(covenants.map((c) => creatorAddressOf(c)).filter((addr) => addr && !HOUSE_CREATOR_ADDRESSES.has(addr)))].sort().join('\n');
  const paidCreatorKey = Object.keys(placementByAddress).length > 0
    ? Object.entries(placementByAddress)
      .filter(([, placed]) => placed && ACTIVE_PLACEMENT_RANKS.includes(placed.placement_rank))
      .map(([addr]) => addr)
      .sort()
      .join('\n')
    : null;
  const { rows: paidCreatorRows } = usePaidCreatorCovenants(
    kaspaNetwork,
    paidCreatorKey,
  );
  const studioCatalogCandidates = useMemo(() => {
    const paidPublished = (paidCreatorRows || []).filter((row) => (
      row?.has_custom_ui === true || row?.custom_ui_source === 'creator'
    ));
    const rows = mergeSearchRows(paidPublished, covenants)
      .filter((row) => !isHouseRow(row));
    // Exact-id search is an audit path and does not need a publication preview.
    // Keyword and wallet results use the same catalogue policy as Explore.
    // Every search result needs its Studio page read: the Explore allowlist
    // checks the signed publish before a result can show (owner rule).
    if (Array.isArray(searchResults?.data)) {
      rows.push(...searchResults.data);
    }
    return rows;
  }, [covenants, paidCreatorRows, searchResults]);
  const studioCatalog = useStudioCatalog(studioCatalogCandidates, eventIndex);
  covenantsRef.current = covenants;
  studioCatalogRef.current = studioCatalog;
  const studioMarketRows = useStudioMarketRows(kaspaNetwork, eventIndex);
  const hiddenMarketPublicationIndex = useMemo(
    () => buildHiddenMarketPublicationIndex(marketCatalogueRows),
    [marketCatalogueRows],
  );
  const extraPools = useMemo(() => {
    const extra = {};
    Object.entries(studioCatalog).forEach(([tx, st]) => {
      const p = poolsFromTheme(st.theme);
      if (p) extra[tx] = p;
    });
    return extra;
  }, [studioCatalog]);


  // Category filtering happens server-side (q terms). The default (curated) view ALSO drops opaque
  // P2SH client-side so the purity rule is live even before the backend genuine_only fix deploys;
  // "Show all" (includeRaw) shows every indexed commitment. An opaque commitment is one whose
  // script does not classify as a known covenant template (secret until spend).
  const isOpaqueP2sh = (c) => {
    // A Studio page is a website. The crawler still files many funded locks as
    // p2sh-commitment; hiding those after a creator publishes would keep every
    // visitor-built site off Explore until someone hard-coded the tx id.
    if (c?.has_custom_ui === true || c?.custom_ui_source === 'creator') return false;
    const ct = (c.covenant_type || '').toLowerCase();
    const kind = String(c.redeem_kind || '').toLowerCase();
    if (kind && kind !== 'p2sh-commitment' && !kind.startsWith('p2sh')) return false;
    if (ct.startsWith('p2sh-') && ct !== 'p2sh-commitment') return false;
    return c.category === 'P2SH Commitments' || ct === 'unknown' || ct === 'p2sh-commitment' || ct === '';
  };
  // Token/name inscription envelopes are NOT covenants and never render in this
  // explorer (owner directive 2026-08-13, second ruling); they stay indexed and
  // reachable by direct search or id.
  // Covenants only, and only ones that could BE covenants: token/name inscription
  // envelopes are excluded, and so is anything older than the Toccata fork that
  // made covenant opcodes valid (owner directive 2026-08-13). The archival import
  // carried third-party rows back to 2023 with no DAA score; a 13-month-old
  // script output is a pay-to-script-hash lock, not a covenant.
  const catalogueEligible = (c) => {
    const projection = eventForCovenant(c, eventIndex);
    if (projection && ['quarantined', 'unavailable'].includes(projection.publication_section)) {
      return false;
    }
    if (covenantIsEventPublication(c, studioCatalog[bareTx(c?.tx_id)], eventIndex)
      && !projection
      && marketCatalogueVerified) {
      return false;
    }
    return isPublishedCovenantCatalogueEligible(
      c,
      studioCatalog[bareTx(c?.tx_id)],
      hiddenMarketPublicationIndex,
      marketCatalogueVerified,
    );
  };
  // Owner rule t55u: only user-published covenants appear. House rows are never listed.
  const creatorVersion = useCreatorResolution(covenants, fetchCovenantDetail);
  const listedCovenants = useMemo(
    () => mergeSearchRows(
      (paidCreatorRows || []).filter((row) => row?.has_custom_ui === true || row?.custom_ui_source === 'creator'),
      covenants,
    ).filter((row) => !NAMED_STUDIO_COVENANT_IDS.includes(bareTx(row?.tx_id)) && !EXPLORE_RETIRED_DEMO_IDS.has(bareTx(row?.tx_id)) && !isHouseRow(row)),
    // creatorVersion re-runs the house filter once a pending creator resolves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [covenants, paidCreatorRows, creatorVersion],
  );
  listedRef.current = listedCovenants;
  const covenantOnly = listedCovenants.filter((c) => !isArtifactRow(c)
    && isPostToccataCovenant(c)
    && !isHiddenMarketPair(c, studioCatalog)
    && catalogueEligible(c));
  // Owner 2026-11-23: only useful events. Auto-named covenants with no page and
  // test or debug pages never reach any Explore list. Their own id URL and search still work.
  const notExploreNoise = (c) => !isExploreNoise({
    name: explorerDisplayName(c, studioCatalog),
    hasPage: c?.has_custom_ui === true || c?.custom_ui_source === 'creator' || hasStudioUI(c, studioCatalog) || isPublishedExploreSite(c),
    description: studioCatalog?.[bareTx(c?.tx_id)]?.description || '',
  });
  const survivingCovenants = (includeRaw ? covenantOnly : covenantOnly.filter((c) => !isOpaqueP2sh(c))).filter(notExploreNoise);


  // LIVE locked balances: fetch every covenant and pool address through this site's batch API.
  // One shared read covers the list and the featured pool totals; the old pool hook issued one
  // node request per address every five seconds, competing with the batch read and exhausting the
  // per-visitor node-read budget on a cold load. Fed the FULL loaded list (not the filtered view)
  // so balances and live TVL stay stable when the Verified-only toggle changes. A covenant whose
  // live balance is 0 has been spent and moves to the "Spent covenants" section. Unknown or failed
  // readings remain unknown and never become a fabricated zero.
  // In spent-history mode the list IS the server-indexed spent set: no live
  // re-checks (probing 15k historical addresses would hammer the public node
  // for a state the indexer already recorded), so feed the hook nothing.
  const allMarketPools = useMemo(
    () => ({ ...MARKET_POOLS, ...extraPools }),
    [extraPools],
  );
  const catalogLockAddrs = Object.values(studioCatalog)
    .map((rec) => rec && rec.theme && rec.theme.live_lock && rec.theme.live_lock.address)
    .filter(Boolean);
  const liveBalanceAddrs = showSpentHistory
    ? []
    : [...new Set([
      ...listedCovenants.map((c) => c.address),
      ...catalogLockAddrs,
      ...Object.values(allMarketPools).flatMap((p) => [
        p.yes_address, p.no_address, p.white_address, p.black_address, p.pot_address,
      ]),
    ].filter(Boolean))];
  const liveBalances = useLiveBalances(liveBalanceAddrs, kaspaNetwork);
  const [p2shFollow, setP2shFollow] = useState({});
  const followTargetsKey = survivingCovenants
    .filter((c) => (hasStudioUI(c, studioCatalog) || isPublishedExploreSite(c)) && c.address)
    .map((c) => `${bareTx(c.tx_id)}:${c.address}`)
    .sort()
    .join('|');
  useEffect(() => {
    const targets = followTargetsKey ? followTargetsKey.split('|').map((row) => {
      const split = row.indexOf(':kaspa:');
      if (split < 0) return null;
      return { id: row.slice(0, split), address: row.slice(split + 1) };
    }).filter(Boolean) : [];
    if (!targets.length) return undefined;
    const controller = new AbortController();
    let stop = false;
    const run = async () => {
      const next = {};
      for (const target of targets) {
        if (stop) return;
        const live = liveBalances[target.address];
        if (!(live && live.status === 'ok' && live.sompi === 0)) continue;
        try {
          const hop = await followLiveP2sh({
            originTxId: target.id,
            originAddress: target.address,
            fetchUtxos: (addr) => fetchAddressUtxos(addr, kaspaNetwork, controller.signal, { fallback: true }),
            fetchTxs: (addr) => fetchAddressTransactions(addr, kaspaNetwork, controller.signal),
          });
          if (hop && hop.hop >= 1 && hop.amountSompi > 0n) {
            next[target.id] = {
              txId: hop.txId,
              address: hop.address,
              kas: Number(hop.amountSompi) / 1e8,
            };
          }
        } catch { /* keep the original reading */ }
      }
      if (!stop) setP2shFollow(next);
    };
    run();
    return () => { stop = true; controller.abort(); };
  }, [followTargetsKey, liveBalances, kaspaNetwork]);
  const marketVolumes = useMemo(
    () => marketVolumesFromLiveBalances(allMarketPools, liveBalances),
    [allMarketPools, liveBalances],
  );
  // Two sources, in priority order. A SUCCESSFUL live read wins because it is newer than the
  // backend's last refresher pass; where there is no live answer we now fall back to the server's
  // VERIFIED state instead of to is_active. That fallback is the fix: before it, a covenant the
  // backend had checked and found empty still landed in the active list whenever the browser's own
  // fetch was slow, failed, or was past the 150-address cap the hook applies.
  //
  // Unverified stays in the active list on purpose - it is the only list there is - but the card
  // itself labels it UNVERIFIED rather than ACTIVE, so nothing here asserts funds we have not seen.
  //
  // DROP SPENT COVENANTS, THEN BACKFILL. Two earlier attempts each fixed one half
  // of this and broke the other, so the shape here is deliberate:
  //
  //   - Splitting on the LIVE reading alone made the page SHRINK. The balances
  //     arrive one address at a time from a rate-limited public node, so every
  //     reload resolved a different subset before paint and a different number of
  // covenants survived: a page of 60 could render as four.
  //   - Splitting on the SERVER state alone kept the page full but pinned drained
  //     covenants to the TOP of a view labelled "All funded", showing 0 KAS and a
  //     SPENT badge above covenants that still hold money.
  //
  // Neither is acceptable, and neither is necessary: the fetch already pulls
  // FETCH_LIMIT rows, so there is a SPARE POOL behind the page. A covenant that is
  // spent by either source is removed from the active list and the gap is filled
  // from that pool, which is why the count can stay at PAGE_SIZE while the spent
  // ones leave. The page neither shrinks as balances land nor leads with corpses.
  //
  // Membership still never depends on how MANY balances have resolved: an
  // unresolved or failed reading leaves a covenant active (fundingStateWithLive
  // falls back to the server state), so a slow node cannot empty the page. It can
  // only change WHICH covenants fill the tail, and the tail is the spare pool.
  const spentByEither = (c) => {
    const id = bareTx(c && c.tx_id);
    const pair = marketVolumes[c.tx_id] || marketVolumes[id];
    if (pair && Number.isFinite(Number(pair.total)) && Number(pair.total) <= 0) return true;
    const hop = p2shFollow[id];
    if (hop && Number(hop.kas) > 0) return false;
    const rec = studioCatalog[id];
    const lockAddr = rec?.theme?.live_lock?.address;
    if (lockAddr) {
      const lockLive = liveBalances[lockAddr];
      if (lockLive && lockLive.status === 'ok' && Number(lockLive.sompi) > 0) return false;
      if (!lockLive || lockLive.status !== 'ok') return false;
    }
    if (isPublishedExploreSite(c)) {
      if (publishedSiteTvl(c, rec) > 0) return false;
      if (!rec || rec.missing || rec.absent) return false;
    }
    if (c.funding_state === 'empty') return true;
    return fundingStateWithLive(c, liveBalances[c.address]) === EMPTY;
  };
  const eventSectionOf = (c) => eventForCovenant(c, eventIndex)?.publication_section || null;
  const liveActive = survivingCovenants.filter((c) => {
    const section = eventSectionOf(c);
    if (section === 'active') return true;
    if (section) return false;
    return !spentByEither(c);
  });
  const awaitingEventCovenants = survivingCovenants.filter((c) => eventSectionOf(c) === 'awaiting_resolution');
  const recoveryEventCovenants = survivingCovenants.filter((c) => eventSectionOf(c) === 'recovery_or_settlement');
  const historyEventCovenants = survivingCovenants.filter((c) => eventSectionOf(c) === 'history');
  const liveSpent = survivingCovenants.filter((c) => !eventSectionOf(c) && spentByEither(c));

  // SHOW EVERY COVENANT THAT WAS FETCHED (owner ruling). This used to slice the
  // survivors down to a whole multiple of PAGE_SIZE so the count could not wobble
  // with the filter drop rate. The cost was worse than the wobble it prevented: the
  // request pulls FETCH_LIMIT rows and roughly 97 of 100 survive the artifact and
  // Toccata filters, so the slice HID about 37 covenants that were already loaded,
  // already rendered-ready, and sitting one button click away for no reason a reader
  // could see. A list that holds back rows it already has is the glitch, not the
  // remedy.
  //
  // The count is still stable in the way that actually mattered: the severe wobble
  // (a page of 60 rendering as 4) came from the live-balance race, and that is fixed
  // above by only removing a covenant on a SUCCESSFUL zero reading. What remains is
  // the handful of rows the filters legitimately drop, which differs by a few between
  // reloads because the chain keeps indexing. A first load therefore shows at least
  // PAGE_SIZE and typically the whole fetched batch, and the scroll sentinel appends the next.
  const activeCovenants = liveActive;
  const spentIds = new Set(liveSpent.map((c) => bareTx(c.tx_id)));
  const extraSpentCovenants = [];
  for (const c of studioMarketRows) {
    const id = bareTx(c.tx_id);
    if (spentIds.has(id)) continue;
    const empty = c.funding_state === 'empty' || Number(c.current_balance_kas) === 0
      || spentByEither(c);
    if (!empty) continue;
    spentIds.add(id);
    extraSpentCovenants.push(c);
  }
  const spentCovenants = [...historyEventCovenants, ...liveSpent, ...extraSpentCovenants];
  const tvlOf = (c) => chainTvlKas(c);
  const [placementNow, setPlacementNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const now = Math.floor(Date.now() / 1000);
    const expiries = covenants.map((c) => c.placement_expires_at)
      .filter((expiry) => Number.isSafeInteger(expiry) && expiry >= now);
    if (!expiries.length) return undefined;
    const delay = Math.min(2_147_483_647, (Math.min(...expiries) + 1) * 1000 - Date.now());
    const timer = setTimeout(() => setPlacementNow(Math.floor(Date.now() / 1000)), Math.max(1, delay));
    return () => clearTimeout(timer);
  }, [covenants, placementNow]);
  const liveBalanceOf = (c) => {
    const rec = studioCatalog[bareTx(c && c.tx_id)];
    const lockAddr = rec?.theme?.live_lock?.address;
    const lockLive = lockAddr ? liveBalances[lockAddr] : null;
    if (lockLive && lockLive.status === 'ok') return lockLive;
    const followed = liveReadingWithFollow(c, liveBalances, p2shFollow);
    if (followed && followed.status === 'ok' && Number(followed.kas) > 0) return followed;
    const hasPublishedLock = rec && (rec.theme?.raffle_kit || rec.theme?.live_lock || rec.raffle_kit);
    const kitKas = publishedSiteTvl(c, rec);
    if (hasPublishedLock && kitKas > 0) {
      return { status: 'ok', kas: kitKas, sompi: Math.round(kitKas * 1e8) };
    }
    if (isPublishedExploreSite(c)) return undefined;
    return followed;
  };
  const visibleCovenants = sortExplorerCovenants(
    activeCovenants.map((c) => applyCreatorPlacement(c, placementByAddress)),
    sortBy,
    tvlOf,
    placementNow,
  );
  // Interactive lists every funded covenant whose redeem script is on record.
  // Published Studio sites with a preview lead. Locks with no authored page sit last.
  // Paid MAX, then PRO, then BUILDER, then everyone else, each group by on-chain locked KAS.
  const pageClass = (c) => {
    if (!c?.interactive || isClosedPlayEvent(c)) return 'record';
    return 'interactive';
  };
  const isFeaturedEventCard = (c) => hasStudioUI(c, studioCatalog);
  const featuredCovenants = visibleCovenants.filter(isFeaturedEventCard);
  // featuredCovenants.map keeps the featured partition in one predicate.
  const standardCovenants = visibleCovenants.filter((c) => !isFeaturedEventCard(c) && eventSectionOf(c) !== 'active');
  const interactiveStandard = standardCovenants.filter((c) => pageClass(c) !== 'record');
  const indexedStandard = standardCovenants.filter((c) => pageClass(c) === 'record');
  const interactiveFeatured = featuredCovenants.filter((c) => pageClass(c) !== 'record');
  const indexedFeatured = featuredCovenants.filter((c) => pageClass(c) === 'record');
  // Owner rule t55u: no house market cards. Only user-published covenants appear.
  const interactiveCovenants = [...interactiveFeatured, ...interactiveStandard]
    .filter((c) => !isClosedPlayEvent(c))
    .map((c) => applyCreatorPlacement(c, placementByAddress));
  const hasInteractiveEvents = interactiveCovenants.length > 0;
  const chessListed = interactiveCovenants.find((c) => bareTx(c.tx_id) === CHESS_EVENT_TX)
    || covenants.find((c) => bareTx(c.tx_id) === CHESS_EVENT_TX);
  // Explore Interactive is Studio-published pages on compiled covenants only.
  // Lock rooms and overlay event routes are not events.
  const websiteRows = visibleCovenants
    .filter((c) => c && c.interactive && !isClosedPlayEvent(c) && pageClass(c) === 'interactive')
    .filter((c) => bareTx(c.tx_id) !== CHESS_EVENT_TX)
    // Only sites people published. Named house pages are not listed.
    .filter((c) => !NAMED_STUDIO_COVENANT_IDS.includes(bareTx(c.tx_id)) && !isHouseRow(c))
    .map((c) => {
      const rec = studioCatalog[bareTx(c.tx_id)];
      return {
        kind: 'covenant',
        covenant: c,
        tvl_kas: tvlOf(c),
        creator_address: creatorAddressOf(c),
        timestamp: c.timestamp,
        placement_rank: c.placement_rank,
        placement_expires_at: c.placement_expires_at,
        creator_tier: c.creator_tier,
        designed: designedEventSite({
          covenant: c,
          catalog: rec,
          name: explorerDisplayName(c, studioCatalog),
        }) || HOUSE_COVENANT_IDS.has(bareTx(c.tx_id)),
      };
    });
  // Events deployed from Studio: the same rows, the same tier stamp and the same sort as the rest.
  const creatorEventRows = creatorEvents.rows.map((row) => applyCreatorPlacement(row, placementByAddress));
  const publicEvents = uniqueExploreRows(
    sortPublicEvents(
      [...creatorEventRows],
      (row) => Number(row.tvl_kas) || 0,
      placementNow,
    ).map((item) => {
      if (item.kind !== 'covenant') return item;
      const liveTx = studioCatalog[bareTx(item.covenant?.tx_id)]?.theme?.live_lock?.tx_id;
      return liveTx ? { ...item, catalogLiveTx: liveTx } : item;
    }),
  ).filter((item) => {
    if (item.kind === 'event_template') return true;
    // Spent shows the Studio events whose coins are all spent, Open shows the rest.
    // a Studio event whose coins are all spent is not shown, in any list.
    if (item.kind === 'creator_event') return item.spent !== true;
    if (item.kind === 'standing' || item.kind === 'market') return false;
    const name = explorerDisplayName(item.covenant, studioCatalog);
    if (isGenericExploreTitle(name)) return false;
    if (isExploreNoise({ name, hasPage: true, description: studioCatalog?.[bareTx(item.covenant?.tx_id)]?.description || '' })) return false;
    // Owner rule: only events made through the normal public Covex flow.
    if (!exploreAllowed(item.covenant, studioCatalog?.[bareTx(item.covenant?.tx_id)])) return false;
    // Explore v4: GET /api/explore/events must name it too (deploy-record + TERMINAL by the deployer).
    if (!exploreEventListed(exploreEvents.ids, item.covenant?.tx_id)) return false;
    // a page that is not a Studio publish and whose coin is spent is not listed.
    if (isRemovedPage(removedPages, [item.covenant?.tx_id])) return false;
    if (!showSpentHistory && PARTICIPATION_CLOSED.has(name)) return false;
    return true;
  });
  const feedSymbols = [...new Set(publicEvents.flatMap((item) => {
    const name = item.kind === 'covenant'
      ? explorerDisplayName(item.covenant, studioCatalog?.[bareTx(item.covenant.tx_id)])
      : item.kind === 'market'
        ? (item.market?.display_name || item.market?.question)
        : '';
    const symbol = inferEventFeedSymbol({ name });
    return symbol ? [symbol] : [];
  }))];
  const quotes = useSignedQuotes(feedSymbols);
  const interactiveShown = publicEvents.length;
  const indexedShown = (indexedTotal || indexedRows.length)
    + visibleCovenants.filter((c) => c.interactive && pageClass(c) === 'record').length;
  const visibleSearchCovenants = !searchResults
    ? []
    : searchResults.type === 'covenant'
      ? searchResults.data
      : searchResults.data.filter((c) => !isHiddenMarketPair(c, studioCatalog) && catalogueEligible(c));
  // Owner rule: search on Explore never surfaces a row the grid blocks.
  const allowedSearchCovenants = visibleSearchCovenants.filter((c) => exploreAllowed(c, studioCatalog?.[bareTx(c?.tx_id)]));
  // a keyword search also reads the cards the grid shows right now (the same rows, no list of
  // its own), so a card on the page is never answered with No results.
  const searchCardHits = searchResults?.query
    ? exploreCardHits(
      publicEvents,
      searchResults.query,
      { nameOf: (c) => explorerDisplayName(c, studioCatalog), descriptionOf: (c) => studioCatalog?.[bareTx(c?.tx_id)]?.description || '' },
      new Set(allowedSearchCovenants.map((c) => bareTx(c?.tx_id))),
    )
    : [];

  const listedCreatorKey = [...new Set(
    [
      ...[...interactiveCovenants].map((row) => creatorAddressOf(row)),
      ...creatorEvents.rows.map((row) => creatorAddressOf(row)),
    ].filter((addr) => addr && !HOUSE_CREATOR_ADDRESSES.has(addr)),
  )].sort().join('\n');
  // One lookup per creator across the two overlapping sets. Keep the
  // first list request ahead of all supplemental tier reads.
  const creatorKey = [...new Set([pageCreatorKey, listedCreatorKey].flatMap((key) => key ? key.split('\n') : []))].sort().join('\n');
  useStampCreatorPlacements(creatorKey, 1, setPlacementByAddress);

  // Search is the kind filter. An empty browse is an empty index, not a kind
  // the visitor picked from a menu.
  const noRows = !showSpentHistory && !loading && !error && covenants.length === 0;
  const isEmptyMainnet = isMainnet(kaspaNetwork) && noRows;
  // THE COUNT AND THE GRID MUST BE THE SAME CLAIM. listTotal is the SERVER's total
  // for this query, and the server knows nothing about the three filters this page
  // applies afterwards (artifact rows, the Toccata floor, opaque P2SH). On two views
  // those filters delete everything the server sent: "Verified only" returns rows
  // that are 93% archival imports with block_daa_score = 0, and "Sort: Oldest"
  // returns 100% of them at every offset. The page then printed "2,211 funded
  // on-chain" and an enabled "Load more (2,211 total)" above an empty grid, and the
  // button could not add a card however many times it was pressed. When nothing the
  // server sent can render, say that instead of the server's number, and do not
  // offer a control whose handler cannot succeed.
  const allRowsFiltered = covenants.length > 0 && survivingCovenants.length === 0;
  const placementCreators = pageCreatorKey ? pageCreatorKey.split('\n').filter(Boolean) : [];
  const placementReady = placementCreators.every((addr) => Object.prototype.hasOwnProperty.call(placementByAddress, addr));
  // 2026-11-23 v4: every card appears at the same time, in
  // its latest form. Skeletons stay up until the list, every Studio page and the
  // creator placements have answered on this visit, then the whole grid renders
  // at once. One slow read cannot hold the grid past CARDS_READY_CAP_MS.
  const cardsAnswered = !loading && !!studioCatalog.settled && placementReady && !templatesLoading && !exploreEvents.loading && !creatorEvents.loading;
  useEffect(() => {
    if (cardsShown) return undefined;
    if (cardsAnswered) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- one-way latch: the grid shows once and stays
      setCardsShown(true);
      return undefined;
    }
    if (loading) return undefined;
    const timer = setTimeout(() => setCardsShown(true), CARDS_READY_CAP_MS);
    return () => clearTimeout(timer);
  }, [cardsAnswered, cardsShown, loading]);
  const listBusy = (loading && publicEvents.length === 0)
    || (!showSpentHistory && !error && !noRows && !cardsShown);
  // the live event count beside the search bar. Ready only when the grid itself is
  // shown and every read behind publicEvents (the covenant list, the Studio catalogue, the Studio
  // events and the removed-pages list) has answered. A failed first read of the Studio events is
  // not an answer, so the count stays hidden rather than showing too few.
  const liveCountReady = !listBusy && cardsShown && !loading && !!studioCatalog.settled
    && !exploreEvents.loading && !creatorEvents.loading && !creatorEvents.failed;

  return (
    <>
      {exploreOnly ? null : (<>
      <section ref={firstScreenRef} className="covex-first-screen relative z-10 flex min-h-[calc(100dvh-4rem)] flex-col justify-start px-4 pt-2 sm:px-6 lg:justify-start">
        <div className="covex-aurora" style={{ top: 0, left: 0, right: 0, marginLeft: 'auto', marginRight: 'auto', width: 900, height: 420, maxWidth: '92vw' }} aria-hidden="true" />
        <div className="covex-first-screen-inner relative max-w-6xl mx-auto grid w-full items-center gap-4 pt-3 text-left sm:gap-10 sm:pt-5 flex-1 min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,32rem)_minmax(0,1fr)] lg:items-stretch lg:gap-6 xl:grid-cols-[minmax(0,34rem)_minmax(0,1fr)]">
          <div className="isolate relative z-10 flex h-full min-w-0 flex-col justify-center py-4 text-left animate-[slide-up_0.55s_cubic-bezier(0.16,1,0.3,1)_0.05s_both]">
          <h1 className="h-display covex-hook-title text-white light:text-slate-900 mb-3 animate-[slide-up_0.55s_cubic-bezier(0.16,1,0.3,1)_0.05s_both]">
            Interactive<br />
            Covenants on<br />
            <span className="covex-hook-kaspa text-kaspa-green light:text-teal-700">
              Kaspa
            </span>
          </h1>
          <p className="lede covex-hook-lede mb-6 animate-[slide-up_0.55s_cubic-bezier(0.16,1,0.3,1)_0.08s_both]">
            Rules written in{' '}
            <span className="text-kaspa-green light:text-emerald-700 font-semibold">SilverScript</span>, enforced by Kaspa.<br className="hidden sm:inline" />{' '}
            Build the event interface around them in Studio<br className="hidden sm:inline" />{' '}
            and publish it all with one signature.
          </p>
          <div className="covex-hero-actions flex flex-wrap gap-3">
            <Button asChild variant="kaspa" size="lg" className="covex-build-cta h-14 min-h-12 rounded-2xl">
              <Link
                to="/sandbox"
                className="px-8 font-bold"
              >
                Build your own Covenant
              </Link>
            </Button>
          </div>
          </div>
          <a
            href="#explorer-results"
            className="covex-community-cta group mt-6 sm:mt-12 lg:mt-0 lg:self-end"
            data-community-hook="1"
            aria-label="See what the Kaspa community has built"
            onClick={(event) => {
              const node = document.getElementById('explorer-results');
              if (!node) return;
              event.preventDefault();
              node.scrollIntoView({ behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' });
              node.focus({ preventScroll: true });
            }}
          >
            <h2 className="covex-community-cta-copy">
              See what the<br />
              <span className="covex-community-cta-kaspa">Kaspa</span> community<br />
              has built
              <svg
                className="covex-community-cta-chevron covex-scroll-cue md:hidden"
                viewBox="0 0 20 12"
                fill="none"
                aria-hidden="true"
              >
                <path d="M2 2 L10 10 L18 2" stroke="#49eacb" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </h2>
            <svg
              className="covex-community-cta-arrow covex-scroll-cue hidden md:block"
              viewBox="0 0 48 72"
              fill="none"
              aria-hidden="true"
            >
              <line x1="24" y1="4" x2="24" y2="52" stroke="#49eacb" strokeWidth="3.25" strokeLinecap="round" />
              <path d="M12 40 L24 56 L36 40" stroke="#49eacb" strokeWidth="3.25" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </a>
        </div>
      </section>
      </>)}

      <div id="explorer-results" tabIndex={-1} className="covex-explore-band relative z-10 w-full px-3 sm:px-6 lg:px-8 pb-14 scroll-mt-[4rem]">
        <div className="explorer-toolbar bg-transparent">
          {/* no Spent tab. A covenant that is fully spent shows no cover and no event anywhere. */}
          {/* how many live events there are, next to the search bar. The number is
              publicEvents.length, the same list the grid below renders, and it is drawn only once
              that list has fully answered, so it never shows a wrong number while loading. */}
          {liveCountReady ? (
            <p className="explorer-toolbar-count explorer-live-count" data-live-count={publicEvents.length}>
              {publicEvents.length} live {publicEvents.length === 1 ? 'event' : 'events'}
            </p>
          ) : null}
          <form
            onSubmit={(e) => { setActiveTab('search'); handleSearch(e); }}
            className="explorer-search-form min-w-0"
          >
            <label htmlFor="explorer-search" className="sr-only">Search</label>
            <div
              className="explorer-search-shell field-shell box-border flex min-h-11 w-full items-center gap-2"
              onClick={() => searchInputRef.current?.focus()}
            >
              <span className="shrink-0 text-[#c8c8cc]" aria-hidden="true">
                {searchLoading
                  ? <Spinner variant="inverse" size="xs" label="Searching" />
                  : <Search size={16} />}
              </span>
              <input
                id="explorer-search"
                ref={searchInputRef}
                type="text"
                inputMode="search"
                aria-label="Search"
                placeholder="Event, address or transaction ID"
                value={searchQuery}
                onChange={(e) => {
                  ++searchGeneration.current;
                  setSearchLoading(false);
                  setSearchError(null);
                  setSearchResults(null);
                  setSearchQuery(e.target.value);
                }}
                className="h-11 min-h-11 min-w-0 flex-1 appearance-none bg-transparent text-base text-[#f7f8fa] caret-[#f7f8fa]"
                spellCheck={false}
                autoComplete="off"
                enterKeyHint="search"
              />
              {searchQuery ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={(e) => {
                    e.stopPropagation();
                    setActiveTab('explore');
                    setSearchResults(null);
                    setSearchError(null);
                    ++searchGeneration.current;
                    setSearchLoading(false);
                    setSearchQuery('');
                    setResolvedChip(null);
                    searchInputRef.current?.focus();
                  }}
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center text-[#86868b] hover:text-[#f7f8fa]"
                >
                  <X size={14} />
                </button>
              ) : null}
            </div>
          </form>
        </div>

        {/* SEARCH TAB */}
        {activeTab === 'search' && (
          <div className="space-y-6">
            {/* Search by creator address: jumps straight to that address's portfolio page
                (/address/:addr), which lists every covenant the address created/owns. The page
                exists but was only reachable by a direct URL; this surfaces it. */}
            <form onSubmit={openCreatorPortfolio} className="flex items-center gap-2 p-2.5 rounded-xl border border-white/10 light:border-slate-200 bg-white/[0.02] light:bg-white">
              <KeyRound size={15} className="text-kaspa-green shrink-0 ml-1" aria-hidden="true" />
              <label htmlFor="creator-addr" className="sr-only">Search by creator address</label>
              <input
                id="creator-addr"
                type="text"
                value={creatorAddr}
                onChange={(e) => setCreatorAddr(e.target.value)}
                placeholder="Creator address: kaspa:qr... (open their portfolio)"
                className="flex-1 min-w-0 bg-transparent border-none outline-none text-xs font-mono text-white light:text-slate-900 placeholder:text-gray-400 light:placeholder:text-slate-500"
                spellCheck={false}
                autoComplete="off"
              />
              <button
                type="submit"
                disabled={!creatorAddr.trim()}
                className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-bold bg-kaspa-green/15 border border-kaspa-green/30 text-kaspa-green light:text-emerald-700 hover:bg-kaspa-green/25 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                <ArrowRight size={12} /> Portfolio
              </button>
            </form>
            {/* Resolved chip: a.kas or.k name that resolved to an address. The caption
                names the source. A subname caption says the address is an entry, not a
                chain-proven owner. */}
            {resolvedChip && !searchLoading && (
              <div className="flex items-center flex-wrap gap-2 px-3 py-2 rounded-xl bg-kaspa-green/[0.06] border border-kaspa-green/20 text-xs font-mono">
                <KeyRound size={13} className="text-kaspa-green shrink-0" />
                <span className="text-kaspa-green font-semibold">{resolvedChip.name}</span>
                <span className="text-[#f7f8fa]">{'->'}</span>
                <div className="min-w-0 flex-1">
                  <ChainId value={resolvedChip.address} kind="address" />
                </div>
                <span className="text-[#f7f8fa]">{resolvedChip.caption || 'KNS owner'}</span>
                {resolvedChip.note ? (
                  <span className="basis-full text-[11px] leading-relaxed text-[#f7f8fa]">{resolvedChip.note}</span>
                ) : null}
              </div>
            )}
            {searchLoading && (
              <div className="flex flex-col items-center justify-center py-16 text-gray-300 gap-3" role="status" aria-busy="true">
                <Spinner size="lg" label="Searching" />
                <p className="text-sm font-mono">Searching…</p>
              </div>
            )}
            {searchError && !searchLoading && searchCardHits.length === 0 && (
              <div className="p-6 rounded-2xl bg-red-500/[0.04] border border-red-500/20 text-center" role="status" aria-live="polite">
                <p className="text-sm text-red-400 font-mono mb-1">No results</p>
                <p className="text-xs text-[#f7f8fa] light:text-slate-600 mb-4">{searchError}</p>
                <div className="flex flex-wrap items-center justify-center gap-2 text-[11px]">
                  <span className="text-[#f7f8fa] light:text-slate-600">Search instead by</span>
                  <button onClick={() => { setSearchQuery('kaspa:'); setSearchError(null); }} className="px-2.5 py-1 rounded-xl border border-white/10 light:border-slate-200 text-gray-300 light:text-slate-600 hover:text-kaspa-green hover:border-kaspa-green/30 transition-colors font-mono">an address</button>
                  <button onClick={() => { setSearchQuery('kaspa.k'); setSearchError(null); }} className="px-2.5 py-1 rounded-xl border border-white/10 light:border-slate-200 text-[#f7f8fa] hover:text-kaspa-green hover:border-kaspa-green/30 transition-colors font-mono">a .k name</button>
                  <button onClick={() => { setSearchQuery('covenant.kas'); setSearchError(null); }} className="px-2.5 py-1 rounded-xl border border-white/10 light:border-slate-200 text-[#f7f8fa] hover:text-kaspa-green hover:border-kaspa-green/30 transition-colors font-mono">a .kas name</button>
                </div>
              </div>
            )}
            {searchResults && !searchLoading && allowedSearchCovenants.length === 0 && searchCardHits.length === 0 && searchResults.data.length > 0 && !(searchResults.standing || []).length && (
              <div className="rounded-xl border border-white/10 light:border-slate-200 bg-white/[0.03] light:bg-white px-4 py-3" role="status">
                <p className="text-sm text-gray-300 light:text-slate-600">No public catalogue results match this search.</p>
              </div>
            )}
            {searchResults && !searchLoading && !searchError && searchCardHits.length === 0 && searchResults.data.length === 0 && !(searchResults.standing || []).length && (
              <div className="rounded-xl border border-white/15 bg-[#12161e] px-4 py-6 text-center" role="status">
                <p className="text-sm text-white/80">No covenants match this search.</p>
              </div>
            )}
            {searchResults && !searchLoading && (allowedSearchCovenants.length > 0 || searchCardHits.length > 0 || (searchResults.standing || []).length > 0) && (
              <div className="space-y-8">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-mono text-kaspa-green">
                    {`Found ${allowedSearchCovenants.length + searchCardHits.length + (searchResults.standing || []).length} result${(allowedSearchCovenants.length + searchCardHits.length + (searchResults.standing || []).length) !== 1 ? 's' : ''}`}
                  </span>
                </div>
                {searchCardHits.length > 0 && (
                  <div data-search-cards="1">
                    <p className="mb-3 text-[11px] font-bold uppercase tracking-[0.16em] text-[#49eacb]">Events</p>
                    <div className={EVENT_GRID}>
                      {searchCardHits.map((item, i) => {
                        if (item.kind === 'event_template') return <GameTemplateCard key={`template-${item.game.key}-${item.game.title}`} game={item.game} />;
                        if (item.kind === 'creator_event') return <CreatorEventCard key={`event-${item.project.id}`} row={item} />;
                        const c = item.covenant;
                        return (
                          <CovenantCard
                            key={c.tx_id || i}
                            covenant={c}
                            index={i}
                            liveBalance={liveBalanceOf(c)}
                            ownerAddress={address}
                            featured={!!item.designed}
                            plain={!item.designed}
                            uniform
                            pools={marketVolumes[c.tx_id] || marketVolumes[bareTx(c.tx_id)]}
                            catalog={studioCatalog}
                            eventIndex={eventIndex}
                            tipDaa={tipDaa}
                            quote={quotes[inferEventFeedSymbol({ name: explorerDisplayName(c, studioCatalog) })]}
                          />
                        );
                      })}
                    </div>
                  </div>
                )}
                {searchResultGroups(allowedSearchCovenants).map((group) => (
                  <div key={group.label}>
                    <p className="mb-3 text-[11px] font-bold uppercase tracking-[0.16em] text-[#49eacb]">{group.label}</p>
                    <div className={EVENT_GRID}>
                      {group.rows.map((c, i) => (
                        <CovenantCard
                          key={c.tx_id || i}
                          covenant={c}
                          index={i}
                          ownerAddress={address}
                          liveBalance={liveBalanceOf(c)}
                          featured={hasStudioUI(c, studioCatalog) || !!c.interactive}
                          pools={marketVolumes[c.tx_id] || marketVolumes[bareTx(c.tx_id)]}
                          catalog={studioCatalog}
                          tipDaa={tipDaa}
                          quote={quotes[inferEventFeedSymbol({ name: explorerDisplayName(c, studioCatalog) })]}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* EXPLORE TAB - all covenants, premium at top */}
        {activeTab === 'explore' && (
          <>
            {listBusy && (
              <div className="grid grid-cols-1 items-stretch gap-4 sm:grid-cols-2 min-[56rem]:grid-cols-3 xl:grid-cols-4" role="status" aria-busy="true">
                <span className="sr-only">Loading events</span>
                {Array.from({ length: 6 }).map((_, i) => (
                  <CovenantCardSkeleton key={i} face="event" />
                ))}
              </div>
            )}
            {error && (
              <div className="glass-panel rounded-2xl p-8 text-center border border-red-500/20">
                <AlertTriangle size={32} className="mx-auto mb-3 text-red-400 light:text-red-600" aria-hidden="true" />
                <p className="text-sm font-semibold text-red-400 light:text-red-600 mb-5">{error}</p>
                <button
                  type="button"
                  onClick={() => setReloadKey((k) => k + 1)}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl border border-white/15 light:border-slate-300 bg-white/[0.03] light:bg-white text-white/85 light:text-slate-700 font-semibold text-sm hover:border-white/30 light:hover:border-slate-400 hover:bg-white/[0.06] light:hover:bg-slate-50 hover:text-white light:hover:text-slate-900 transition-[color,background-color,border-color,box-shadow] duration-150"
                >
                  <Repeat size={15} aria-hidden="true" /> Try again
                </button>
              </div>
            )}
            {/* Empty Kaspa view: covenants are live on Kaspa, but this view currently
                indexes none for the selected filter. Invite the visitor to build the
                first one rather than implying activity that is not there. */}
            {isEmptyMainnet && (
              <div className="relative glass-panel rounded-2xl p-10 text-center overflow-hidden">
                <div className="covex-aurora" aria-hidden="true" style={{ top: -20, left: 0, right: 0, marginLeft: 'auto', marginRight: 'auto', width: 380, height: 200, maxWidth: '90vw', opacity: 0.5 }} />
                <p className="relative z-10 text-lg font-semibold text-white light:text-slate-900 mb-1.5">Nothing in this view yet.</p>
                <p className="relative z-10 text-sm text-gray-300 light:text-slate-600 mb-5">Build a covenant in the Sandbox and it will appear in this explorer.</p>
                <div className="relative z-10 flex flex-wrap items-center justify-center gap-3">
                  <Link
                    to="/sandbox"
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-kaspa-green text-black font-bold text-sm shadow-ambient transition-[color,background-color,border-color,box-shadow] duration-200"
                  >
                    Build a covenant <ArrowRight size={16} />
                  </Link>
                </div>
              </div>
            )}
            {/* Spent-history empty state: nothing indexed as spent for this
                view. One-click route back to the active covenants. */}
            {noRows && !isEmptyMainnet && (
              <div className="relative glass-panel rounded-2xl p-10 text-center overflow-hidden">
                <div className="covex-aurora" aria-hidden="true" style={{ top: -20, left: 0, right: 0, marginLeft: 'auto', marginRight: 'auto', width: 380, height: 200, maxWidth: '90vw', opacity: 0.5 }} />
                <p className="relative z-10 text-lg font-semibold text-white light:text-slate-900 mb-5">Nothing in this view yet.</p>
                <div className="relative z-10 flex flex-wrap items-center justify-center gap-3">
                  <Button asChild>
                    <Link to="/sandbox">Build a covenant</Link>
                  </Button>
                </div>
              </div>
            )}
            {!showSpentHistory && studioMarketsStale && (
              <div
                role="status"
                className="mb-4 rounded-xl border border-amber-300/25 bg-amber-300/[0.07] px-4 py-3 text-sm text-amber-100 light:border-amber-500/30 light:bg-amber-50 light:text-amber-900"
              >
                Live event status could not refresh, so event cards are hidden until verification recovers.
              </div>
            )}
            {!showSpentHistory && templatesError ? (
              <p role="status" className="mb-4 text-sm text-gray-400 light:text-slate-600">{templatesError}</p>
            ) : null}

            {!listBusy && (publicEvents.length > 0 || covenants.length > 0) && (
              <div className={!showSpentHistory && shownClass === 'interactive' ? 'relative mx-auto w-full' : undefined}>
                {survivingCovenants.length === 0 && publicEvents.length === 0 ? (
                  /* Teach-empty-state: the server sent rows and NONE of them is a
                     covenant this explorer can show. Say which of those two things
                     happened, because they call for different actions: the copy used
                     to read "No covenants match those filters" above a header
                     claiming 2,211 matches, which reads as a broken page rather than
                     as the filter mismatch it is. */
                  <FilteredEmptyState
                    headline="Nothing here can be shown as a covenant."
                    body={`The index matched ${listTotal.toLocaleString()} row${listTotal === 1 ? '' : 's'} for this view, and every one of them is filtered out here: inscription artifacts are not covenants, opaque commitments keep their script secret until they are spent, and rows from before the fork that made covenant opcodes valid are ordinary script locks. Clear the filters to return to the view that renders.`}
                    onClear={resetFilters}
                  />
                ) : (
                  <>
                    {(interactiveStandard.length > 0 || interactiveFeatured.length > 0 || publicEvents.length > 0) ? (
                      <div>
                            {(publicEvents.length > 0 || !showSpentHistory) ? (
                              <div className="grid grid-cols-1 items-stretch gap-4 sm:grid-cols-2 min-[56rem]:grid-cols-3 xl:grid-cols-4 explorer-live-sites" data-live-sites="1">
                                {publicEvents.map((item, i) => {
                                  if (item.kind === 'event_template' && !showSpentHistory) {
                                    return <GameTemplateCard key={`template-${item.game.key}`} game={item.game} />;
                                  }
                                  if (item.kind === 'creator_event') {
                                    return <CreatorEventCard key={`event-${item.project.id}`} row={item} />;
                                  }
                                  if (item.kind === 'covenant') {
                                    const c = item.covenant;
                                    return (
                                      <CovenantCard
                                        key={c.tx_id || i}
                                        covenant={c}
                                        index={i}
                                        liveBalance={liveBalanceOf(c)}
                                        ownerAddress={address}
                                        featured={!!item.designed}
                                        plain={!item.designed}
                                        uniform
                                        pools={marketVolumes[c.tx_id] || marketVolumes[bareTx(c.tx_id)]}
                                        catalog={studioCatalog}
                                        eventIndex={eventIndex}
                                        tipDaa={tipDaa}
                                        quote={quotes[inferEventFeedSymbol({ name: explorerDisplayName(c, studioCatalog) })]}
                                      />
                                    );
                                  }
                                  return null;
                                })}
                                {!showSpentHistory && publicEvents.length < 4 && (
                                  <article className="cs-site cs-xcard explore-build-tile" data-theme="creator-event" data-build-tile="1" style={{ '--cs-accent': '#49EACB' }}>
                                    <Link to="/sandbox" className="cs-xcard-cover" aria-label="Start in Build" tabIndex={-1}>
                                      <span className="cs-hero-bg" aria-hidden="true" />
                                      <svg className="explore-build-art" viewBox="0 0 600 480" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
                                        <defs>
                                          <radialGradient id="ebt-glow" cx="50%" cy="46%" r="60%"><stop offset="0" stopColor="#0f3a32" /><stop offset="1" stopColor="#050b0a" /></radialGradient>
                                          <pattern id="ebt-grid" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M40 0H0V40" fill="none" stroke="#49eacb" strokeOpacity="0.09" strokeWidth="1" /></pattern>
                                        </defs>
                                        <rect width="600" height="480" fill="url(#ebt-glow)" />
                                        <rect width="600" height="480" fill="url(#ebt-grid)" />
                                        <g fill="none" stroke="#49eacb" strokeLinecap="round" strokeLinejoin="round">
                                          <rect x="190" y="150" width="220" height="180" rx="22" strokeOpacity="0.55" strokeWidth="3" strokeDasharray="10 12" />
                                          <path d="M262 214l-30 26 30 26M338 214l30 26-30 26" strokeWidth="6" strokeOpacity="0.95" />
                                          <path d="M312 206l-24 68" strokeWidth="6" strokeOpacity="0.6" />
                                        </g>
                                        <g fill="#49eacb"><circle cx="190" cy="150" r="6" /><circle cx="410" cy="150" r="6" fillOpacity="0.6" /><circle cx="190" cy="330" r="6" fillOpacity="0.6" /><circle cx="410" cy="330" r="6" /></g>
                                      </svg>
                                      <span className="cs-xcard-shade" aria-hidden="true" />
                                    </Link>
                                    <div className="cs-xcard-body">
                                      <h3 className="cs-xcard-title">Your covenant <span className="text-[#49eacb]">here</span></h3>
                                      <p className="cs-xcard-status">Write it in Build, deploy it on Kaspa and design its page in Studio.</p>
                                      <PlatformMeta slot />
                                      <PlatformActions to="/sandbox" label="Start in Build" detailsTo="/readme" />
                                    </div>
                                  </article>
                                )}
                              </div>
                            ) : (
                              <p className="text-sm text-white/70">No live events in this view.</p>
                            )}
                            <AutoLoadSentinel hasMore={interactiveHasMore} loading={loadingMore} onLoad={() => loadMoreSection('interactive')} countVisible={countExplorerCards} doneText="" />
                      </div>
                    ) : (
                      <p className="text-sm text-gray-400 light:text-slate-600 py-6 text-center">No covenant matching these filters still holds KAS.</p>
                    )}

                    {awaitingEventCovenants.length > 0 && (
                      <div className="mt-10">
                        <div className="flex items-center gap-2 mb-3">
                          <span className="label-xs text-gray-400">Awaiting resolution</span>
                          <span className="text-[10px] text-gray-500 font-mono">{awaitingEventCovenants.length.toLocaleString()} event{awaitingEventCovenants.length === 1 ? '' : 's'} past ticket admission</span>
                        </div>
                        <MotionStaggerGrid
                          className="grid grid-cols-1 items-stretch gap-4 md:grid-cols-3"
                          prefersReduced /* every card at once, no staggered reveal */
                          items={awaitingEventCovenants}
                          keyFor={(c, i) => c.tx_id || i}
                          renderItem={(c, i) => (
                            <CovenantCard covenant={c} index={i} liveBalance={liveBalanceOf(c)} ownerAddress={address} catalog={studioCatalog} eventIndex={eventIndex} />
                          )}
                        />
                      </div>
                    )}

                    {recoveryEventCovenants.length > 0 && (
                      <div className="mt-10">
                        <div className="flex items-center gap-2 mb-3">
                          <span className="label-xs text-gray-400">Recovery or settlement needed</span>
                          <span className="text-[10px] text-gray-500 font-mono">{recoveryEventCovenants.length.toLocaleString()} resolved event{recoveryEventCovenants.length === 1 ? '' : 's'} with funds still locked</span>
                        </div>
                        <MotionStaggerGrid
                          className="grid grid-cols-1 items-stretch gap-4 lg:gap-5 md:grid-cols-3"
                          prefersReduced /* every card at once, no staggered reveal */
                          items={recoveryEventCovenants}
                          keyFor={(c, i) => c.tx_id || i}
                          renderItem={(c, i) => (
                            <CovenantCard covenant={c} index={i} liveBalance={liveBalanceOf(c)} ownerAddress={address} catalog={studioCatalog} eventIndex={eventIndex} />
                          )}
                        />
                      </div>
                    )}

                    {/* no history of spent covenants. */}
                  </>
                )}
                {/* Infinite scroll. There is no button and no server total:
                    the total counts rows this list filters out. While filters leave the
                    grid short the sentinel stays near the viewport and keeps asking, one
                    paced request at a time, until the server has no more. */}
                <AutoLoadSentinel key={showSpentHistory ? 'spent' : 'open'} hasMore={hasMore} loading={loadingMore} onLoad={loadMore} countVisible={countExplorerCards} />

                {/* Below the list, clear of the header. One door into Build: a single
                    button on the solid list background, no box around it . */}
                {(showSpentHistory || publicEvents.length >= 4) && <div className="explore-build-band mt-8 flex justify-center px-2">
                  <Link
                    to="/sandbox"
                    className="covex-build-door inline-flex w-fit max-w-full items-center justify-center text-center focus:outline-none focus-visible:ring-2 focus-visible:ring-[#49eacb] focus-visible:ring-offset-2 focus-visible:ring-offset-[#05070a]"
                  >
                    Build your own Covenant
                  </Link>
                </div>}
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}

/* ─────────────────────────────────────────────────────────────────────────────
   THE COVENANT CARD. This is the single most-rendered unit in the product: on
   mainnet roughly nine rows in ten are an IMPORTED, INDEXED UTXO LOCK, and this
   card is what one looks like.

   WHAT AN IMPORTED ROW ACTUALLY CARRIES (column defaults from 0001_schema.sql and
   literals from the archival import): covenant_type 'unknown', creator_addr '',
   script_hex '', block_daa_score 0 (so annotate_finality writes finality 'pending'
   onto history that is years old), enforcement_reality 'decorative', interactive
   false, and ONE boilerplate description sentence byte-identical across thousands
   of rows. The list serializer sets "name" to covenant_type, so the wire value of
   `name` on such a row is literally the word `unknown`.

   WHAT THIS CARD USED TO DO WITH THAT, AND WHY IT DOES NOT ANY MORE:
     - it printed `unknown` as a bold 18px title. A covenant with no name is a FACT.
       The card now leads with what IS known (how much is locked, and at which
       address) and the type resolves through the shared humanizer to a true phrase,
       `Script Commitment`, which is exactly what a hashed undisclosed script is.
     - it printed the boilerplate paragraph as if it were per-covenant content,
       clamped to two lines and cut mid-word on 27 cards out of 30. A sentence
       identical on 27 cards carries zero bits, so it is suppressed outright rather
       than replaced with a different invented sentence.
     - it painted a per-tx_id decorative hue, a 13-entry category gradient set, a
       per-tier gradient band, a tier glow and an infinite conic border rotation.
       Nine distinct hues appeared across the first nine cards, encoding nothing.
       AT MOST TWO HUES MAY APPEAR ON A CARD, and one of them must be the
       enforcement hue. That is what makes the deletions non-negotiable.
     - it fell back to the covenant's OWN address as its creator, so an imported
       lock presented itself as its own deployer and linked to a portfolio for it.
       That is a fabricated attribution. Absent is now printed as absent.
     - it painted an amber `Pending` chip derived from block_daa_score 0, in the hue
       reserved for resolver-attested, on archival history years old.

   The grammar is the covenant page's stat rail and nothing else: label above
   figure, mono tabular, hairline dividers, colour only where colour means
   something.
   ───────────────────────────────────────────────────────────────────────────── */
// Exported (named) so the card contract can be mounted directly by
// pages/__tests__/explorerIndexedCard.test.jsx without the page's fetch effects.
// The page renders it through MotionStaggerGrid exactly as before.
// ── The creator site, shown rather than described. ──
//
// A covenant whose creator BUILT a page is the headline object of this grid, and until now the
// only thing that said so was a wider card with a green hairline. A visitor scrolling the
// explorer could not tell a designed site from a bare script commitment without opening it. This
// renders the actual published page as the card's banner, so the work is what invites the click.
//
// THERE ARE TWO KINDS OF PUBLISHED PAGE AND THIS HANDLES BOTH.
// A first version understood only the raw-HTML kind and would have shown "could not load" on the
// dominant case. Verified against a real published covenant (343fd0dc): its custom_ui_html is
// EMPTY and the page is four blocks in custom_ui_config.puck_data. A preview that reads only the
// HTML calls a working, designed site a failure.
//
//   puck_data present  ->  render it through the SAME renderer the covenant page uses, scaled
//   creator HTML       ->  frame it, sandboxed
//
// THREE DELIBERATE CHOICES.
//
// 1. Creator HTML is reduced to an inert thumbnail before it reaches this frame. Script elements
//    are removed, and the empty sandbox still gives the document an opaque origin and denies
//    scripts, same-origin access, popups, forms and top navigation. Its only parent relay is
//    read-only pool data, scoped to this frame's source window.
//
// 2. It fetches immediately when a featured card mounts, and only for covenants the list already
//    flagged. The list endpoint omits both heavy payloads, so this costs one detail request per
//    featured card, and there is normally a handful in a page of results. The block renderer is
// imported dynamically for the same reason: the explorer must not carry the whole component
//    catalog on every visit just in case a designed covenant appears.
//
// 3. The preview is inert. pointer-events are off and the frame is not focusable: this is a
//    picture of a page, not the page, so the card's own link keeps the click and a stray anchor
//    inside a creator document can never take a visitor somewhere the card did not promise.
// The width the thumbnail lays out at before it is scaled down. It matches
// the scoped Puck wrapper below, so a page renders its poster layout and is then
// fitted to the card, rather than reflowing to a phone layout at card width.
const PREVIEW_DESIGN_WIDTH = 640;
const PREVIEW_DESIGN_HEIGHT = 720;

function CreatorSitePreview({ covenantId, name, fill = false, pools, previewHtml, live }) {
  const [result, setResult] = useState(null);
  // Never show a previous covenant/config while its replacement is loading.
  const current = result?.covenantId === covenantId && result?.previewHtml === previewHtml ? result : null;
  const hasPage = typeof previewHtml === 'string' && previewHtml.length > 10;
  const state = hasPage ? (current?.state || 'loading') : (typeof previewHtml === 'string' ? 'empty' : 'loading');
  const doc = hasPage ? (current?.doc || null) : null;
  const boxRef = useRef(null);
  const iframeRef = useRef(null);
  const poolsRef = useRef(pools);
  useEffect(() => { poolsRef.current = pools; }, [pools]);
  // FIT TO THE CARD, MEASURED, not to a fixed fraction guessed at write time.
  // This was a hardcoded 0.26, which put a 1024px design into 266px of an 840px card: the
  // site rendered as a small picture in the top-left corner with dead space beside it, which
  // is the opposite of showing someone the page. The scale is the card's own width over the
  // design width, so the page always fills the card exactly.
  const [scale, setScale] = useState(0.5);
  const pushPools = useCallback(() => {
    const w = iframeRef.current && iframeRef.current.contentWindow;
    const p = poolsRef.current;
    if (!w) return;
    if (p) w.postMessage({ type: 'COVENANT_POOL', yesKas: p.yes, noKas: p.no }, '*');
    // A catalogue thumbnail is a visual preview, not a live price terminal. Fetching all three
    // attestor feeds here multiplied each feed by every mounted card and every iframe-ready event,
    // which made one cold Explorer visit exhaust the edge request bucket. The full covenant page
    // owns live feed subscriptions; the catalogue stays on the verified list and pool snapshots.
  }, []);
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return undefined;
    const fit = (w) => { if (w > 0) setScale(w / PREVIEW_DESIGN_WIDTH); };
    // Measure once synchronously, so the first paint is already correct even where
    // ResizeObserver is unavailable or never fires.
    fit(el.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) fit(e.contentRect.width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => { pushPools(); }, [pools, pushPools]);
  useEffect(() => {
    const onMsg = (e) => {
      if (e.source !== iframeRef.current?.contentWindow || e.origin !== 'null') return;
      if (e.data && e.data.type === 'COVENANT_POOL_READY') pushPools();
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [pushPools]);
  useEffect(() => {
    // No page yet: the catalogue worker is the only reader. One fetch per card
    // is what pushed a cold visit over the edge limit.
    if (typeof previewHtml !== 'string' || previewHtml.length <= 10) return undefined;
    let cancelled = false;
    // Start immediately. A loading-state change must never cancel this request.
    loadCreatorSitePreview(covenantId, { previewHtml, request: fetchJsonTimed })
      .then((next) => { if (!cancelled) setResult({ covenantId, previewHtml, ...next }); })
      .catch(() => { if (!cancelled) setResult({ covenantId, previewHtml, state: 'failed', doc: null }); });
    return () => { cancelled = true; };
  }, [covenantId, previewHtml]);

  const PuckRenderer = doc && doc.kind === 'puck' ? doc.Render : null;

  return (
    <div
      ref={boxRef}
      className={fill
        ? 'absolute inset-0 overflow-hidden bg-[#05070b]'
        : 'relative mb-4 h-64 sm:h-80 rounded-xl overflow-hidden border border-white/[0.08] light:border-slate-200 bg-surface-deep light:bg-slate-900'}
      aria-hidden="true"
    >
      {state === 'ready' && PuckRenderer ? (
        <div className="cvx-puck-thumb-clip absolute inset-0 h-full">
          <div className="cvx-puck-thumb-page" style={{ width: PREVIEW_DESIGN_WIDTH, minHeight: PREVIEW_DESIGN_HEIGHT, '--cvx-thumb-scale': scale }}>
            <PuckRenderer config={doc.config} data={adaptLegacyStudioDocument(doc.data, live)} metadata={{ live: { ...(doc.live || {}), ...(live || {}) } }} />
          </div>
        </div>
      ) : state === 'ready' && doc && doc.kind === 'html' ? (
        <iframe
          ref={iframeRef}
          srcDoc={doc.html}
          title={`Preview of the interface published for ${name}`}
          tabIndex={-1}
          scrolling="no"
          sandbox=""
          onLoad={pushPools}
          className="absolute inset-0 w-full h-full border-0 pointer-events-none bg-[#05070b] overflow-hidden"
          style={{
            width: '100%',
            height: '100%',
            transform: 'none',
          }}
        />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center px-4 text-center">
          <p className="text-[11px] text-gray-500 leading-relaxed">
            {state === 'loading'
              ? 'Loading the published interface...'
              : state === 'failed' ? 'The published interface could not be loaded here.'
                : 'Open this covenant for the full record.'}
          </p>
        </div>
      )}
      {/* A soft floor so a page that ends mid-fold does not look accidentally truncated. */}
      {state === 'ready' && (
        <div className="absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-surface-deep to-transparent pointer-events-none" />
      )}

    </div>
  );
}

export function CovenantCard({ covenant: c, liveBalance, ownerAddress, featured = false, plain = false, pools, catalog, eventIndex, tipDaa = null, quote = null }) {
  const navigate = useNavigate();
  // On a card that leads with the creator's site, the covenant metadata is the SECOND thing
  // a visitor wants, not the first: the page is what invites the click. So the details start
  // folded there and open in place, and every other card is unchanged (a card with no site
  // has nothing else to lead with, so folding its only content would be hiding the card).
  const [detailsOpen, setDetailsOpen] = useState(!featured);
  // The card's funding state. A successful live read of the current lock
  // address wins; a published kit figure stands in until that hop answers.
  // Genesis empty is not spent for a hopped Studio site.
  const recForHop = catalog && catalog[bareTx(c.tx_id)];
  const namedKeep = HOUSE_COVENANT_IDS.has(bareTx(c.tx_id));
  const hop = hopAwareFunding({
    cov: (!recForHop && namedKeep) ? { ...c, funding_state: UNVERIFIED } : c,
    live: liveBalance,
    kitKas: recForHop ? publishedSiteTvl(c, recForHop) : 0,
  });
  const fundState = hop.state;
  const eventProjection = eventForCovenant(c, eventIndex);
  const eventStatus = eventProjection ? eventStatusLabel(eventProjection) : null;
  const isActive = eventProjection
    ? eventAllowsBuy(eventProjection)
    : fundState === FUNDED;
  const isUnverified = fundState === UNVERIFIED;
  const pairYes = Number(pools?.yes);
  const pairNo = Number(pools?.no);
  const seatWhite = Number(pools?.white);
  const seatBlack = Number(pools?.black);
  const isSeats = pools?.kind === 'seats';
  const pairReady = Number.isFinite(pairYes) && Number.isFinite(pairNo);
  const seatsReady = Number.isFinite(seatWhite) && Number.isFinite(seatBlack);
  const volumeKas = isSeats && seatsReady
    ? seatWhite + seatBlack
    : pairReady
      ? pairYes + pairNo
      : hop.kas;

  // THE CLASS SIGNAL. `interactive` true means an UNSPENT p2sh_covenants record
  // exists, so this covenant can genuinely be authorized and claimed. False means
  // indexed only: on record here, but its redeem script is not, so nothing can be
  // claimed through this site.
  //
  // FRESHNESS HONESTY: this flag is served from a 15 second list cache and can lag a
  // spend. So the action word below NAVIGATES and never prepares a spend. The
  // covenant page is the only place a spend starts and it re-reads /covenants/:id
  // live. Do not wire a one-click claim off this flag.
  const claimable = !!c.interactive;

  // ONE NAME, EVERY SURFACE (lib/covenantName.js). The same call backs the covenant
  // page H1 and the creator hero, so a card and the page it links to can never
  // disagree about a name inside one viewport. When nobody named a covenant this
  // returns a typed readable identity, never `unknown` and never a machine id.
  const displayName = explorerDisplayName(c, catalog);

  const st = catalog && catalog[bareTx(c.tx_id)];
  const previewHtml = catalogPreviewHtml(catalog, c.tx_id);
  const posterBg = st && st.backgroundImage;
  // Every featured event uses the same card. Status sits in one corner on
  // chess, draws, predictions, and studio locks. Indexed rows keep the record card.
  if (featured || plain) {
    const creator = creatorAddressOf(c);
    const lockedLabel = volumeKas == null || !Number.isFinite(Number(volumeKas)) || (fundState === UNVERIFIED && !(Number(volumeKas) > 0))
      ? ''
      : `${formatKasExact(volumeKas)} KAS`;
    const live = exploreCardLive({
      covenant: c,
      catalog: st,
      liveKas: volumeKas,
      name: displayName,
      tipDaa,
      quote,
    });
    return (
      <EventStudioCard
        to={`/covenant/${encodeURIComponent(c.tx_id)}`}
        name={displayName}
        hook={(st && st.description) || eventHook(displayName)}
        status={featuredStatus(displayName, eventStatus, fundingLabel(fundState))}
        foot={lockedLabel}
        image={plain && !featured ? '' : cardPhoto(c.tx_id, posterBg)}
        creatorAddress={creator}
        creatorTier={c.creator_tier}
        live={live}
        catalog={st}
        cover={coverFactsFromRow(c, tipDaa, volumeKas)}
        kind={c.redeem_kind}
        plain={plain && !featured}
      />
    );
  }
  // A title is rendered only when there is something title-shaped to say: a human
  // name, or a covenant a visitor can actually act on. An indexed lock leads with
  // its figure and its address instead, which are the facts that differ per row.
  const showTitle = claimable || hasHumanName(c);

  const typeLabel = humanizeCovenantType(c.covenant_type);
  const categoryLabel = c.category || 'general';
  const isGenericCategory = ['general', 'p2sh', 'p2sh commitments'].includes(categoryLabel.toLowerCase());
  // THE CARD'S CLASS CHIP (owner directive 2026-08-13): a crawled row leads with its
  // CATEGORY, never a "METADATA" enforcement word. Token/name artifact rows say what
  // they carry (KRC-20 / KRC-721 / KNS / Inscriptions); opaque commitments say
  // Script Commitment; only covenants with a real deploy record keep the enforcement
  // TrustBadge, because for those the enforcement word is a verified fact.
  const isArtifact = ['KRC-20', 'KRC-721', 'KNS', 'Inscriptions'].includes(c.category || '');
  const hasDeployRecord = c.classification_source === 'deploy-record' || !!c.interactive;
  const classChip = hasDeployRecord ? null : (isArtifact ? c.category : humanizeCovenantType(c.covenant_type));

  // The figure. Verified balance when we have one; for an UNVERIFIED covenant the
  // deploy-time amount is the only number that exists, and the label says so.
  // NO K/M COMPACTION HERE: the covenant page prints 12,500 for a covenant this card
  // used to call 12.5K, and two surfaces must not disagree about one number.
  const verifiedAmount = displayBalanceWithLive(c, liveBalance);
  const amount = verifiedAmount === null ? deployTimeKas(c) : verifiedAmount;
  const figure = formatKasExact(amount);
  // A long grouped integer part steps the figure down rather than wrapping it.
  const figureSize = figure.split('.')[0].length > 7 ? 'text-[22px]' : 'text-[26px]';
  const statusLabel = eventStatus || fundingLabel(fundState);
  const statusKnown = !!statusLabel && !/unavailable|unknown|not available/i.test(String(statusLabel));

  // HARD RULE: when creator_addr is empty there is NO deployer to show, and the
  // covenant's own P2SH address is not a substitute. Absent is printed as absent.
  // A stale kaspatest: derivation on a mainnet row is treated as absent too.
  const rawCreator = (c.creator_addr || '').trim();
  const deployer = (!rawCreator || ((c.network || '').startsWith('mainnet') && rawCreator.startsWith('kaspatest:')))
    ? ''
    : rawCreator;
  const isMine = !!ownerAddress && !!deployer && deployer === ownerAddress;

  // Only a description a person actually wrote for THIS covenant renders. The import
  // boilerplate and the previous invented fallback sentence are both suppressed; when
  // there is nothing to say the card says nothing, which is 44px of height back.
  const description = hasRealDescription(c)
    ? c.description
    : (creatorConfig(c)?.description || '');
  const showDescription = showTitle && !!description;

  const age = relativeAge(c.timestamp);
  const classWord = claimable ? 'Interactive' : 'Indexed';

  return (
    <Link
      to={`/covenant/${encodeURIComponent(c.tx_id)}`}
      aria-label={`${displayName}, ${figure} KAS, ${statusLabel.toLowerCase()}`}
      /* One hairline, one radius, one transition, and no lift: thirty cards rising on
         hover is motion for its own sake. `light:text-slate-900` is load-bearing and
         not cosmetic: the global light link rule paints every anchor that does not
         declare its own light text in brand ink, which used to put two teal links on
         every card competing with the one thing a visitor should click. */
      className={`covex-solid-card group relative flex flex-col rounded-xl border transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/60 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--ds-surface)] light:focus-visible:ring-offset-white bg-[var(--ds-surface)] border-white/[0.07] hover:border-white/15 hover:bg-white/[0.02] light:bg-white light:text-slate-900 light:border-slate-200 light:hover:border-slate-300 light:hover:bg-slate-50 light:shadow-[0_1px_2px_rgba(15,23,42,0.04),0_1px_1px_rgba(15,23,42,0.03)] light:hover:shadow-[0_4px_12px_rgba(15,23,42,0.06)] ${
        /* A designed interactive covenant is the headline object of the grid: it
           breathes more and carries the brand hairline (owner directive 2026-08-13).
           Its two-column span lives on the grid wrapper via itemClassFor. */
        featured ? 'h-full p-5 sm:p-7 border-kaspa-green/25' : 'h-full p-4 sm:p-5'
      } ${
        /* The ONLY chrome difference between the two classes: a 2px left edge in the
           same green as the action word, so the mark and the word agree. */
        claimable ? 'border-l-2 border-l-kaspa-green/40 light:border-l-emerald-600/40' : ''
      }`}
    >
      {/* BLOCK 0. The creator's site, for a card that has one. It leads because it is the
          most informative thing on the card: a visitor can see what was built before
          deciding to open it. */}
      {featured && previewHtml !== '' && <CreatorSitePreview covenantId={c.tx_id} name={displayName} previewHtml={previewHtml} live={overlayStatusOnStudioLive({}, eventProjection)} />}

      {/* The disclosure. Only on a card that has a site to lead with. It is a button inside
          a Link, so it stops the click from navigating; the card's own Open action is
          untouched below and still goes to the covenant. */}
      {featured && !detailsOpen && (
        <button
          type="button"
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); setDetailsOpen(true); }}
          aria-expanded={false}
          className="mb-1 inline-flex items-center gap-1 self-start text-[11.5px] font-semibold text-gray-300 light:text-slate-600 hover:text-white light:hover:text-slate-900 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/60 rounded min-h-[44px] sm:min-h-0"
        >
          Read more about the covenant <ChevronRight size={13} aria-hidden="true" />
        </button>
      )}

      {(!featured || detailsOpen) && (
        <>
      {/* 2026-11-23: title, amount, one short line, Open.
          At most two quiet badges: the class or enforcement chip, and a status only
          when it is known. An unknown status shows nothing. */}
      <div className="flex items-center justify-between gap-2 mb-3 min-h-[20px]">
        <span
          data-event-tier={creatorTierLabel(c.creator_tier).toUpperCase()}
          className="covex-card-badge inline-flex h-5 shrink-0 items-center rounded-md border bg-transparent px-1.5 text-[10px] font-semibold uppercase leading-none tracking-[0.12em] whitespace-nowrap border-white/15 text-white/70 light:border-slate-300 light:text-slate-600"
        >
          {creatorTierLabel(c.creator_tier)}
        </span>
      </div>

      {showTitle && (
        <h3 className="text-[16px] font-bold leading-tight tracking-[-0.01em] truncate text-white mb-1" title={displayName}>
          {displayName}
        </h3>
      )}

      <div className="flex items-baseline gap-1.5 mb-2" title={isUnverified ? 'Amount at deploy' : 'Locked now'}>
        <span className={`font-mono tabular-nums ${figureSize} leading-none font-bold tracking-tight ${isActive ? 'text-white' : 'text-white/60 light:text-slate-500'}`}>
          {figure}
        </span>
        <span className="text-[11px] font-semibold text-white/50">KAS</span>
        <span className="sr-only">{isUnverified ? 'At deploy' : 'Locked now'}</span>
      </div>

      {showDescription && (
        <p className="mb-2 truncate text-[13px] leading-[1.45] text-white/70" title={description}>
          {description}
        </p>
      )}

      {/* The one short line: address with copy, the class word, the output's own age,
          and the txid as a small text link. Each keeps a 44px tap ring. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0 text-[11.5px] text-white/50">
        <span className="inline-flex min-w-0 items-center gap-1" style={{ flex: '1 1 12rem' }}>
          {c.address ? <ChainId value={c.address} kind="address" /> : <span className="truncate">Address not indexed</span>}
        </span>
        <button
          type="button"
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); navigate('/about#indexed'); }}
          title={claimable
            ? 'Interactive: the redeem script is on record and unspent, so you can act on this covenant here.'
            : 'Indexed: this output is on record here, but its redeem script is not, so Covex cannot spend it.'}
          className={`covex-text-link relative before:absolute before:-inset-3 before:content-[''] bg-transparent p-0 outline-none focus-visible:ring-2 focus-visible:ring-[#49eacb]/60 ${claimable ? 'text-[#49eacb]/90' : 'text-white/60'}`}
        >
          {classWord}
        </button>
        {age && (
          <span
            className="tabular-nums"
            title="How long ago this output appeared on-chain. It is the covenant's own age, not the time Covex indexed it."
          >
            <span className="hidden sm:inline">on-chain </span>{age}
          </span>
        )}
        {c.tx_id ? <span className="min-w-0" style={{ flex: '1 1 10rem' }}><ChainId value={c.tx_id} kind="txid" /></span> : null}
        {!isGenericCategory && !classChip && (
          <span className="basis-full min-w-0" title={categoryLabel}>{categoryLabel}</span>
        )}
      </div>

        </>
      )}

      {/* BLOCK 6. Footer: the deployer on the left, the destination on the right. */}
      <div className="mt-auto pt-3 border-t border-white/5 light:border-slate-200 flex items-center justify-between gap-2 text-[11px] font-mono">
        {deployer ? (
          /* The card is itself a <Link>, so a nested <Link> would be invalid HTML:
             navigate programmatically and stop the bubble. */
          <button
            type="button"
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); navigate(`/address/${encodeURIComponent(deployer)}`); }}
            title={`Open the portfolio for ${deployer}`}
            className="inline-flex items-center min-w-0 truncate min-h-[44px] -my-3 sm:min-h-0 sm:my-0 text-gray-400 hover:text-kaspa-green light:hover:text-emerald-700 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/60 rounded"
          >
            <ChainId value={deployer} kind="address" copy={false} />
          </button>
        ) : (
          <span className="text-gray-400 truncate" title="This row was indexed without a deployer address, so there is none to show.">
            Publisher not recorded
          </span>
        )}
        {claimable ? (
          isMine ? (
            <button
              type="button"
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); navigate(`/covenant/${encodeURIComponent(c.tx_id)}/studio`); }}
              title="You deployed this covenant. Build its page from Studio."
              className="shrink-0 inline-flex items-center gap-1 min-h-[44px] -my-3 sm:min-h-0 sm:my-0 font-semibold text-kaspa-green light:text-emerald-700 outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/60 rounded"
            >
              {hasStudioUI(c, catalog) ? 'Edit interface' : (builtOnCovex(c) ? 'Continue in Studio' : 'Build the interface')} <ChevronRight size={13} aria-hidden="true" />
            </button>
          ) : (
            /* The ONLY green text on the card, so a scanner spots the actionable rows
               across a grid without a legend. It navigates; it never prepares a spend. */
            <span className="shrink-0 inline-flex items-center gap-1 font-semibold text-kaspa-green light:text-emerald-700">
              Open <ChevronRight size={13} aria-hidden="true" />
            </span>
          )
        ) : (
          /* Inspection is genuinely all that is on offer here, so the word says so.
             No border, no fill, no glyph, and above all no disabled button. */
          <span className="shrink-0 text-gray-400">Inspect</span>
        )}
      </div>
    </Link>
  );
}
