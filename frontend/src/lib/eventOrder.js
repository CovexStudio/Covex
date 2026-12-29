import { explorePageKey, exploreRowId } from './explorePageKey.js';
// Event order on Explore and the market list.
//
// A live paid window on the creating wallet ranks MAX first, then PRO, then
// BUILDER, then everyone else. Inside a rank, higher on-chain locked value
// comes first, then newest. A higher lock never lifts a lower tier.
// Historic tier words on the row never count. Only the paid-status window does.
// Covenant rows identify the creator as creator_addr. The covenant's own
// address is never a creator.

import { eligiblePaidStatus } from './paidStatus.js';
import { readSpendJson } from './spendJson.js';
import { uint64 } from './exactUint.js';
import { activePlacementRank, PLACEMENT_RANK, tierRankOf } from './explorerSort.js';
import { EMPTY_MARK } from '../siteRules.js';

const TIER_RANK = { MAX: PLACEMENT_RANK.MAX, PRO: PLACEMENT_RANK.PRO, BUILDER: PLACEMENT_RANK.BUILDER };

// Live locked KAS from the chain indexer. Never a Studio kit or a deploy-time snapshot.
export function chainTvlKas(row) {
  if (!row || typeof row !== 'object') return 0;
  const named = Number(row.tvl_kas);
  if (row.tvl_kas != null && Number.isFinite(named) && named >= 0) return named;
  const cur = Number(row.current_balance_kas);
  if (row.current_balance_kas != null && Number.isFinite(cur) && cur >= 0) return cur;
  return 0;
}

// The wallet that created the row. A market uses creator_address. A covenant
// uses creator_addr. A mainnet row must not inherit a kaspatest derivation.
export function creatorAddressOf(row) {
  const market = String(row?.creator_address || '').trim();
  if (market) return market;
  const raw = String(row?.creator_addr || '').trim();
  if (!raw) return '';
  const network = String(row?.network || '');
  if (network.startsWith('mainnet') && raw.startsWith('kaspatest:')) return '';
  return raw;
}

export function studioMarketTvlKas(m) {
  const bids = (m && m.bids) || [];
  const yesListed = ((m && m.participants && m.participants.yes) || []).reduce((s, x) => s + (x.stake_sompi || 0), 0);
  const noListed = ((m && m.participants && m.participants.no) || []).reduce((s, x) => s + (x.stake_sompi || 0), 0);
  const yes = yesListed || bids.filter((b) => b.side === 0).reduce((s, b) => s + (b.stake_sompi || 0), 0);
  const no = noListed || bids.filter((b) => b.side === 1).reduce((s, b) => s + (b.stake_sompi || 0), 0);
  return (Number(yes || 0) + Number(no || 0)) / 1e8;
}

// A transport outage leaves Explore's last checked window alone. An answer
// that fails validation actively clears it. Keep the creator on the result
// so later stamping can check the identity against the actual row too.
export async function readPlacementStatus(response, address) {
  if (!response?.ok) return null;
  try {
    const body = readSpendJson(await response.text());
    if (eligiblePaidStatus(body, address)) return body;
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
  }
  return { status: 'unavailable' };
}

const placementFields = new Set(['status', 'highest_tier', 'expires_at']);

// Active paid window only. Callers supplying the full response instead of a
// checked projection must also supply the address it was requested for.
export function placementFromPaidStatus(body, nowSeconds = Math.floor(Date.now() / 1000), address) {
  if (body?.status !== 'active' || typeof body.highest_tier !== 'string') return null;
  if (Object.keys(body).some(key => !placementFields.has(key)) && !eligiblePaidStatus(body, address)) return null;
  const tier = body.highest_tier.toUpperCase();
  const rank = TIER_RANK[tier];
  const expiry = body.expires_at;
  if (!rank || !Number.isSafeInteger(expiry) || expiry < nowSeconds) return null;
  return { placement_rank: rank, placement_expires_at: expiry, creator_tier: tier };
}

export function withCreatorPlacement(market, paidBody, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!market) return market;
  const addr = creatorAddressOf(market);
  const placed = addr && placementFromPaidStatus(paidBody, nowSeconds, addr);
  if (placed) return { ...market, ...placed };
  return withoutPlacement(market);
}

function withoutPlacement(row) {
  return { ...row, placement_rank: undefined, placement_expires_at: undefined, creator_tier: undefined };
}

export async function attachCreatorPlacements(markets, fetchPaidStatus, nowSeconds = Math.floor(Date.now() / 1000)) {
  const list = Array.isArray(markets) ? markets : [];
  const creators = [...new Set(list.map((m) => creatorAddressOf(m)).filter(Boolean))];
  const paid = {};
  await Promise.all(creators.map(async (addr) => {
    try {
      const body = await fetchPaidStatus(addr);
      if (body) paid[addr] = body;
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
    }
  }));
  return list.map((m) => withCreatorPlacement(m, paid[creatorAddressOf(m)], nowSeconds));
}

// One read per creator. A failed read is omitted so a previous stamp can stay.
// An answered inactive window is null, which clears a stale tier.
export async function lookupCreatorPlacements(addresses, fetchPaidStatus, nowSeconds = Math.floor(Date.now() / 1000)) {
  const unique = [...new Set((Array.isArray(addresses) ? addresses : []).map((addr) => String(addr || '').trim()).filter(Boolean))];
  const out = {};
  await Promise.all(unique.map(async (addr) => {
    try {
      const body = await fetchPaidStatus(addr);
      if (!body) return;
      out[addr] = placementFromPaidStatus(body, nowSeconds, addr);
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
    }
  }));
  return out;
}

// Keep the answered key after expiry, but clear both rank and badge.
export function currentCreatorPlacements(checked, nowSeconds) {
  return Object.fromEntries(Object.entries(checked).map(([addr, placed]) =>
    [addr, activePlacementRank(placed, nowSeconds) ? placed : null]));
}

export function applyCreatorPlacement(row, byAddress) {
  const addr = creatorAddressOf(row);
  if (!row || !addr || !byAddress || !Object.prototype.hasOwnProperty.call(byAddress, addr)) return row;
  const placed = byAddress[addr];
  if (!placed) return withoutPlacement(row);
  return { ...row, ...placed };
}

const GENERIC_SITE_NAME = /^(p2sh[-\s]?silverscript|script commitment|covenant|conditional outcome|hashlock|timelock|relative timelock|p2sh commitment|p2sh-commitment|owner or heir|unknown|your key)$/i;

export function isGenericExploreTitle(name) {
  const title = String(name || '').trim();
  if (!title) return true;
  if (GENERIC_SITE_NAME.test(title)) return true;
  if (/^p2sh(\s|-)/i.test(title)) return true;
  return false;
}

export function exploreRowKey(row) {
  if (!row || typeof row !== 'object') return '';
  if (row.kind === 'event_template') return `template:${row.game?.key || row.key || ''}`;
  if (row.kind === 'creator_event') return `event:${row.project?.id || ''}`;
  if (row.kind === 'standing') return `standing:${row.id || ''}`;
  if (row.kind === 'market') return `market:${row.market?.id || row.id || ''}`;
  const tx = exploreRowId(row.covenant || row);
  if (!tx) return '';
  const live = explorePageKey(row.catalogLiveTx || row.covenant?.live_tx_id)?.key;
  return `cov:${live || tx}`;
}

export function uniqueExploreRows(rows) {
  const seen = new Set();
  const out = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const key = exploreRowKey(row);
    if (!key || key.endsWith(':') || seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

const DESIGN_BLOCKS = new Set([
  'HeroImage', 'Hero', 'HeroMinimal', 'SplitHero', 'CoverStage', 'CTABanner', 'StatBanner',
  'TicketBoard', 'SwitchBoard', 'OutcomeBoard', 'ChessBoard', 'ChessLobby', 'ChessClaim', 'TicTacToeBoard', 'TicTacToeLobby', 'TicTacToeClaim', 'NamesBoard',
  'ImageGallery', 'FeatureGrid', 'Marquee', 'BoardGrid', 'ProcessFlow',
  'TypeBlock', 'ChipRow', 'BentoGrid', 'AnnouncementBar', 'GlowCard', 'ImageBlock', 'Carousel',
  'CoinCover', 'MatchList',
]);

function genericPhoto(url) {
  const path = String(url || '').split('?')[0];
  return !path || path === '/explore/covenant.jpg';
}

// A published Studio page with a preview, photograph, or authored layout.
// Opcode chrome alone is the default lock page and does not count.
// Locked KAS used to RANK Explore cards. Live hop-follow and balance polls
// still paint the card, but they must not reshuffle the grid on every tick.
function kitTicketKas(kit, seats) {
  const ticketSompi = Number(kit?.ticketSompi || kit?.ticket_sompi || 0);
  if (Number.isFinite(ticketSompi) && ticketSompi > 0) return ticketSompi / 1e8;
  if (seats >= 40) return 1;
  if (seats >= 8) return 10;
  return 0;
}

export function publishedSiteTvl(covenant, catalog) {
  const rec = catalog && typeof catalog === 'object' ? catalog : null;
  const kit = rec?.theme?.raffle_kit || rec?.theme?.live_lock?.kit || rec?.raffle_kit;
  if (kit && Array.isArray(kit.slots) && kit.slots.length) {
    const filled = kit.slots.filter(Boolean).length;
    const seed = Number(kit.seedSompi || 0) / 1e8;
    const ticket = kitTicketKas(kit, kit.slots.length);
    const fromKit = (Number.isFinite(seed) ? seed : 0) + filled * ticket;
    if (ticket && fromKit > 0) return fromKit;
  }
  const lockKas = Number(rec?.theme?.live_lock?.kas ?? rec?.theme?.live_lock?.amount_kas);
  if (Number.isFinite(lockKas) && lockKas > 0) return lockKas;
  const cur = Number(covenant?.current_balance_kas);
  if (Number.isFinite(cur) && cur > 0) return cur;
  const amt = Number(covenant?.amount_kaspa);
  return Number.isFinite(amt) ? amt : 0;
}

export function designedEventSite({ covenant, catalog, name } = {}) {
  const rec = catalog && typeof catalog === 'object' ? catalog : null;
  const kindBlob = `${covenant?.redeem_kind || ''} ${covenant?.covenant_type || ''} ${name || rec?.name || ''}`.toLowerCase();
  if (/chess_clock|tictactoe_grid/.test(kindBlob) && (covenant?.has_custom_ui === true || (rec && !rec.absent && !rec.missing))) {
    return true;
  }
  if (!rec || rec.absent || rec.missing) return false;
  const title = String(name || rec.name || covenant?.name || '').trim();
  const human = title.length > 0 && !GENERIC_SITE_NAME.test(title);
  const photo = rec.backgroundImage || '';
  const hasPhoto = typeof photo === 'string' && photo.charAt(0) === '/' && photo.charAt(1) !== '/' && !genericPhoto(photo);
  const types = new Set((Array.isArray(rec.blocks) ? rec.blocks : []).map((row) => row && row.type).filter(Boolean));
  const hasDesign = [...types].some((type) => DESIGN_BLOCKS.has(type));
  if (hasDesign && (human || hasPhoto)) return true;
  if (hasPhoto && human && rec.visible) return true;
  return false;
}

export function sortPublicEvents(rows, tvlOf = studioMarketTvlKas, nowSeconds = Math.floor(Date.now() / 1000)) {
  const list = Array.isArray(rows) ? rows : [];
  const rankOf = (m) => tierRankOf(m, nowSeconds);
  const valueOf = typeof tvlOf === 'function' ? tvlOf : studioMarketTvlKas;
  const timeOf = (m) => {
    const stamp = Number(m?.timestamp ?? m?.created_at ?? 0);
    return Number.isFinite(stamp) ? stamp : 0;
  };
  return list
    .map((m, index) => ({ m, index }))
    .sort((a, b) => {
      const rank = rankOf(a.m) - rankOf(b.m);
      if (rank) return rank;
      // Directory rows carry exact integer sompi. A failed read confers
      // no priority, even if a previous estimate remains visible.
      const exact = row => row.kind === 'creator_event' &&
        (row.coinsUnread || row.snapshot?.problem || row.sompi != null);
      if (exact(a.m) && exact(b.m)) {
        const amount = row => row.coinsUnread || row.snapshot?.problem ? 0n : uint64(row.sompi) ?? 0n;
        const left = amount(a.m), right = amount(b.m);
        if (left !== right) return left > right ? -1 : 1;
      } else {
        const tvl = Number(valueOf(b.m) || 0) - Number(valueOf(a.m) || 0);
        if (tvl) return tvl;
      }
      const time = timeOf(b.m) - timeOf(a.m);
      if (time) return time;
      return a.index - b.index;
    })
    .map((row) => row.m);
}

export function sortStudioEventMarkets(rows, nowSeconds = Math.floor(Date.now() / 1000)) {
  return sortPublicEvents(rows, studioMarketTvlKas, nowSeconds)
    .map(row => row?.creator_tier && !activePlacementRank(row, nowSeconds) ? withoutPlacement(row) : row);
}

// Locked KAS for one event. A Kaspa spot quote is not a card field.
const TVL_UNKNOWN = new Set(['', 'reading the lock', 'open the page', 'n/a', 'n/a kas']);

export function eventCardTvl(lockedLabel) {
  const raw = String(lockedLabel || '').trim();
  const head = raw.split(/ · |, /)[0].trim();
  const lower = head.toLowerCase();
  if (TVL_UNKNOWN.has(lower) || lower.startsWith('$')) return EMPTY_MARK;
  if (lower === 'tvl' || lower === 'tvl -') return EMPTY_MARK;
  if (lower.startsWith('tvl ')) return head.slice(4).trim();
  return head;
}

export function eventCardStatus(status) {
  const raw = String(status || '').trim();
  const lower = raw.toLowerCase();
  if (!raw) return 'Unverified';
  if (lower === 'open' || lower === 'open for tickets') return 'Open';
  if (lower === 'active') return 'Active';
  if (lower === 'awaiting' || lower === 'awaiting resolution') return 'Awaiting';
  if (lower === 'settled' || lower === 'settled on-chain' || lower === 'spent') return 'Settled';
  if (lower === 'parked') return 'Parked';
  if (lower === 'unverified') return 'Unverified';
  return raw;
}

// Kept so older callers cannot paint a spot price next to the lock.
export function eventValueFoot(lockedLabel, quote) {
  void quote;
  const shown = eventCardTvl(lockedLabel);
  return shown === EMPTY_MARK ? '' : shown.replace(/^TVL /, '');
}

export function shortCreatorAddress(address) {
  const raw = String(address || '').trim();
  if (!raw) return '';
  if (raw.length <= 18) return raw;
  return `${raw.slice(0, 12)}...${raw.slice(-5)}`;
}

// covexx pass 4: event groups listed on GET /events/templates carry no creator. They are
// house listings, so they take the best active paid window among the house wallets
// (board 2026-11-26: house events keep their current paid window). A lapsed window gives
// nothing, so the group shows Free and ranks with everyone else, exactly like any creator.
export function bestPlacement(found) {
  let best = null;
  for (const placed of Object.values(found || {})) {
    if (!placed || !placed.placement_rank) continue;
    if (!best || placed.placement_rank > best.placement_rank
      || (placed.placement_rank === best.placement_rank && placed.placement_expires_at > best.placement_expires_at)) best = placed;
  }
  return best;
}

export function withGroupPlacement(game, placed) {
  if (!game || typeof game !== 'object') return game;
  if (game.creator_tier || game.placement_rank) return game;
  if (!placed) return game;
  return { ...game, placement_rank: placed.placement_rank, placement_expires_at: placed.placement_expires_at, creator_tier: placed.creator_tier };
}
