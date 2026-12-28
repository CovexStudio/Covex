// SiteExploreCard.jsx - the Explore card for the seven covenant sites.
// A full-bleed cover in the site's own style, then only the name, the status or stake, and one action.
// The fee and the other details live on the site itself.
import { Link } from 'react-router-dom';
import { ChainId } from '../components/ChainId.jsx';
import { kasText } from '../lib/covenantGames.js';
import SiteHeroArt from './SiteHeroArt.jsx';
import { EVENT_KIND_SET, SITE_COPY, eventTitle, joinOffer, siteEntry, templateSettlement, sitePath, ticBelowMinimum, isPlayGame } from './siteKinds.js';
import { siteAccentOf, siteThemeOf } from './siteTheme.js';
import './covenantSite.css';
import './siteThemes.css';
import './siteExploreCard.css';

const TAGLINE = {
  price_event: 'Above or below the line',
  pool_event: 'Four price ranges',
  guess_cent: 'Closest price guesses',
  tic_match: 'Three in a row takes both deposits',
  connect4: 'Four in a row',
  checkers: 'Checkers matches',
  dead_switch: 'Check-in and heir deadlines',
};

function cardFacts(kind, row, game) {
  if (!row) {
    if (kind === 'tic_match') return { status:'Existing matches only', action:'View matches', to:sitePath(kind) };
    const eligible = row => !row.legacy && templateSettlement(kind, row)?.state === 'available';
    const nOpen = (game?.waiting || []).filter(eligible).length;
    const nLive = (game?.active || []).filter(eligible).length;
    const ev = EVENT_KIND_SET.has(kind);
    const count = nOpen + nLive ? (ev ? `${nOpen + nLive} live now` : kind === 'dead_switch' ? `${nOpen + nLive} armed` : `${nOpen} open ${nOpen === 1 ? 'table' : 'tables'}, ${nLive} in play`) : '';
    return { status: count ? `${TAGLINE[kind]}, ${count}` : TAGLINE[kind], action: kind === 'dead_switch' ? 'Open the switch' : ev || !isPlayGame(kind) ? 'View events' : 'View tables', to: sitePath(kind) };
  }
  const value = kasText(row.current_coin?.value_sompi);
  const template = EVENT_KIND_SET.has(kind) || kind === 'tic_match';
  const amount = value && row.current_coin?.unspent !== true
    ? `last indexed ${value}` : value || 'Amount unavailable';
  const to = sitePath(kind, row.covenant_id);
  const entry = siteEntry(kind, row);
  if (entry?.stake) return { ...entry, to };
  if (entry) return { ...entry, status: `${entry.status}, ${amount}`, to };
  if (row.placement === 'finished') return { status: `Finished, ${amount}`, action: template ? 'See the payout status' : 'See the payout', to };
  if (kind === 'dead_switch') return { status: value ? `${value} locked` : amount, action: 'Open the switch', to };
  if (ticBelowMinimum(kind, row)) return { status: 'Below the 1 KAS minimum', action: 'Details', to };
  const offer = joinOffer(kind, row);
  if (row.placement === 'waiting' && offer) return { status: `Waiting for a player, ${kasText(offer.stake)} deposit`, action: `Join for ${kasText(offer.total)}`, to };
  return { status: 'In play now', action: 'Watch', to };
}

export default function SiteExploreCard({ game: gameIn, row = null }) {
  const kind = gameIn.key;
  // A tic tac toe table opened below the script minimum refuses every join: it is not an open table.
  const game = !row && kind === 'tic_match' && Array.isArray(gameIn.waiting) ? { ...gameIn, waiting: gameIn.waiting.filter((r) => !ticBelowMinimum(kind, r)) } : gameIn;
  const f = cardFacts(kind, row, game);
  const title = eventTitle(kind, row, game);
  return (
    <article className="cs-site cs-xcard" data-theme={siteThemeOf(kind)} data-game={kind} data-template-card={row ? undefined : '1'} data-covenant-id={row?.covenant_id} style={{ '--cs-accent': siteAccentOf(SITE_COPY[kind]?.accent || '#3DEBD2') }}>
      <Link to={f.to} className="cs-xcard-cover" aria-label={`${title}: ${f.action}`} tabIndex={-1}>
        <span className="cs-hero-bg" aria-hidden="true" />
        <span className="cs-hero-grid" aria-hidden="true" />
        <SiteHeroArt kind={kind} fit="xMidYMid slice" />
        <span className="cs-xcard-shade" aria-hidden="true" />
      </Link>
      <div className="cs-xcard-body">
        <h3 className="cs-xcard-title">{title}</h3>
        {row?.covenant_id ? <div className="cs-xcard-id"><ChainId value={row.covenant_id} kind="id" /></div> : null}
        <p className="cs-xcard-status">{f.status}</p>
        <Link to={f.to} className="cs-btn cs-btn-solid cs-btn-wide cs-xcard-cta">{f.action}</Link>
      </div>
    </article>
  );
}
