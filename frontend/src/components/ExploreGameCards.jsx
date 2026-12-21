// Discovery renders covers and reads template listings without loading the game action panels.
import { NG_KINDS, COVENANT_SITE_KINDS } from '../lib/useTemplates.js';
import { Link } from 'react-router-dom';
import { CoverArt } from '../lib/studioCover.jsx';
import { CHESS_COVER_SVG } from '../lib/chessCoverArt.js';
import './CovexGamePlay.css';
import './ExploreCovenantGames.css';
import '../sites/exploreUniform.css';
import SiteExploreCard from '../sites/SiteExploreCard.jsx';
import RaffleExploreCard from '../sites/raffle/RaffleExploreCard.jsx'; // RAFFLE t70u

export function Art({ game, compact }) {
  return NG_KINDS.has(game.key) || game.art === 'ranges' || game.art === 'chessboard' ? <CovexCoverArt art={game.art} /> : <CoverArt art={game.art} compact={compact} />;
}

/** One registered, non-hidden template card in the main Explore grid, matching EventStudioCard's CoverFace. */
export function GameTemplateCard({ game }) {
  if (game.key === 'raffle') return <RaffleExploreCard body={game.body} tier={game.creator_tier} />;
  if (COVENANT_SITE_KINDS.has(game.key)) return <SiteExploreCard game={game} />;
  const open = (game.waiting || []).length;
  const live = (game.active || []).length;
  const counts = open + live ? `${open} open ${open === 1 ? 'table' : 'tables'}, ${live} in play` : '';
  const status = counts ? `Two players, timed moves, ${counts}` : 'Two players, timed moves';
  const to = game.key === 'chess' ? '/studio/games/chess' : `/studio/games/${game.key}`;
  return (
    <article
      className="cs-site cs-xcard"
      data-theme={game.key}
      data-game={game.key}
      data-template-card="1"
      style={{ '--cs-accent': '#49EACB' }}
    >
      <Link className="cs-xcard-cover" to={to} aria-label={`${game.title}: Play now`} tabIndex={-1}>
        <span className="cs-hero-bg" aria-hidden="true" />
        <span className="cs-hero-grid" aria-hidden="true" />
        <div className="cs-art"><Art game={game} compact /></div>
        <span className="cs-xcard-shade" aria-hidden="true" />
      </Link>
      <div className="cs-xcard-body">
        <h3 className="cs-xcard-title">{game.title}</h3>
        <p className="cs-xcard-status">{status}</p>
        <Link to={to} className="cs-btn cs-btn-solid cs-btn-wide cs-xcard-cta">
          Play now
        </Link>
      </div>
    </article>
  );
}

/** Moving covers for the three kinds (motion stops under prefers-reduced-motion). */
export function CovexCoverArt({ art }) {
  if (art === 'ranges') {
    return (
      <svg className="cvx-cover-svg cgp-art" viewBox="0 0 400 400" role="img" aria-label="Four price ranges with a moving price line">
        <rect x="56" y="76" width="288" height="46" rx="10" fill="var(--tok-accent)" fillOpacity="0.10" stroke="var(--tok-accent)" strokeOpacity="0.38" />
        <rect x="56" y="136" width="288" height="46" rx="10" fill="var(--tok-accent)" fillOpacity="0.18" stroke="var(--tok-accent)" strokeOpacity="0.55" />
        <rect x="56" y="196" width="288" height="46" rx="10" fill="var(--tok-accent)" fillOpacity="0.10" stroke="var(--tok-accent)" strokeOpacity="0.38" />
        <rect x="56" y="256" width="288" height="46" rx="10" fill="var(--tok-accent)" fillOpacity="0.06" stroke="var(--tok-muted)" strokeOpacity="0.32" />
        <g className="cvx-cover-sway">
          <line x1="200" x2="200" y1="60" y2="320" stroke="var(--tok-text)" strokeWidth="2" />
          <circle cx="200" cy="159" r="7" fill="var(--tok-accent)" />
        </g>
      </svg>
    );
  }
  if (art === 'discs' || art === 'connect4') {
    const cells = [];
    for (let r = 0; r < 6; r += 1) for (let c = 0; c < 7; c += 1) cells.push([r, c]);
    return (
      <svg className="cvx-cover-svg cgp-art" viewBox="0 0 400 400" role="img" aria-label="Connect 4 grid, 7 columns by 6 rows, with a disc dropping">
        <rect x="60" y="80" width="280" height="240" rx="18" fill="var(--tok-accent)" fillOpacity="0.08" stroke="var(--tok-accent)" strokeOpacity="0.5" />
        {cells.map(([r, c]) => {
          // 7 columns by 6 rows. Two discs each on the board (stacked from the bottom), then the first player drops a third.
          const DISC = { '0-2': 1, '0-3': 2, '0-4': 1, '1-3': 2 };
          const filled = !!DISC[`${r}-${c}`];
          const p1 = DISC[`${r}-${c}`] === 1;
          return <circle key={`${r}-${c}`} cx={90 + c * 37} cy={295 - r * 38} r="14" fill={filled ? (p1 ? 'var(--tok-accent)' : '#F2B84B') : 'none'} stroke="var(--tok-muted)" strokeOpacity="0.35" />;
        })}
        <circle className="cgp-art-drop" cx={90 + 4 * 37} cy="60" r="14" fill="var(--tok-accent)" />
      </svg>
    );
  }
  if (art === 'chessboard') {
    // a factual board. The art is lib/chessCoverArt.js, drawn from covers/boards.py: a1 dark, h1 light,
    // White at the bottom, the full start position, then 1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 4.Ba4 Nf6 5.O-O Be7, legal moves only.
    return <span className="cgp-chess-art" style={{ display: 'block' }} dangerouslySetInnerHTML={{ __html: CHESS_COVER_SVG }} />;
  }
  if (art === 'checkers') {
    const sq = [];
    for (let r = 0; r < 8; r += 1) for (let c = 0; c < 8; c += 1) sq.push([r, c]);
    return (
      <svg className="cvx-cover-svg cgp-art" viewBox="0 0 400 400" role="img" aria-label="Checkers on an 8 by 8 board, men on the dark squares, a man jumping">
        {sq.map(([r, c]) => <rect key={`${r}-${c}`} x={80 + c * 30} y={80 + r * 30} width="30" height="30" fill={(r + c) % 2 ? 'var(--tok-accent)' : 'transparent'} fillOpacity="0.14" />)}
        {/* Men stand on dark squares only (a1 dark, bottom left). White jumps the black man diagonally. */}
        <circle cx="95" cy="305" r="11" fill="#F3F5F8" />
        <circle cx="275" cy="125" r="11" fill="#F2B84B" />
        <circle cx="185" cy="215" r="11" fill="#F2B84B" className="cgp-art-taken" />
        <circle className="cgp-art-jump" cx="155" cy="245" r="11" fill="#F3F5F8" />
      </svg>
    );
  }
  return (
    <svg className="cvx-cover-svg cgp-art" viewBox="0 0 400 400" role="img" aria-label="A heartbeat line that resets at each check-in">
      <circle cx="200" cy="200" r="120" fill="none" stroke="var(--tok-muted)" strokeOpacity="0.3" />
      <circle className="cgp-art-ring" cx="200" cy="200" r="120" fill="none" stroke="var(--tok-accent)" strokeWidth="3" strokeDasharray="754" />
      <path className="cgp-art-beat" d="M90 200 H160 L178 150 L200 250 L222 170 L236 200 H310" fill="none" stroke="var(--tok-accent)" strokeWidth="3" strokeLinejoin="round" />
    </svg>
  );
}
