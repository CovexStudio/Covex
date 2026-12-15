// /studio/games: the template "Start a game" picker is removed (owner t80u).
// Events are authored in Studio by writing SilverScript, compiling, and
// building the website. /studio/games redirects there. Chess keeps its event
// page at /studio/games/chess (and live boards at /studio/games/chess/:hash/:gtx).
import { useEffect, useMemo } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { setPageTitleOverride, clearPageTitleOverride } from '../lib/pageTitle.js';
import { Art, CreatePanel, TOKENS, TerminalPanel, listedGames, useTemplates } from '../components/ExploreCovenantGames.jsx';
import CovenantDetails from '../components/details/CovenantDetails.jsx';
import { feeSentence } from '../lib/covenantGames.js';
import '../components/ExploreCovenantGames.css';
import SiteBackBar from '../sites/SiteBackBar.jsx';
import '../components/ChessGamePage.css';

export default function StudioGames() {
  const { kind } = useParams();
  const { body, loading, error } = useTemplates();
  const games = useMemo(() => listedGames(body), [body]);
  const game = kind ? games.find((g) => g.key === kind) : null;

  useEffect(() => {
    if (game?.title) setPageTitleOverride([game.title]);
    return () => clearPageTitleOverride();
  }, [game?.title]);

  if (!kind) return <Navigate to="/studio" replace />;

  return (
    <main className={`sg-page${kind === 'chess' ? ' chg-hall' : ''}`} style={TOKENS} data-studio-games={kind}>
      <SiteBackBar details={game ? (kind === 'chess' ? <CovenantDetails kind="chess" title={game.title} game={game} /> : <TerminalPanel game={game} />) : null} />
      {!game ? (
        <p className="cg-fine" role="status">{loading ? 'Reading the events' : (error || 'This game is not open here yet.')}</p>
      ) : (
        <div className="sg-detail">
          <section className="sg-detail-art" aria-labelledby="sg-title">
            {kind === 'chess' ? (
              <div className="sg-page-head">
                <h1 id="sg-title" className="cg-sheet-title" data-title-plain="1">{game.title}</h1>
                <p className="cg-sheet-lede">{game.lede}</p>
              </div>
            ) : (
              <div className="sg-hero">
                <div className="cvx-cover-poster" data-cover-art={game.art}><Art game={game} /></div>
                <span className="cg-card-shade" aria-hidden="true" />
                <div className="cg-sheet-head">
                  <h1 id="sg-title" className="cg-sheet-title">{game.title}</h1>
                  <p className="cg-sheet-lede">{game.lede}</p>
                </div>
              </div>
            )}
            <p className="cg-fee-line">{feeSentence(game.fee)}</p>
            <ul className="cg-rules">{game.rules.map((r) => <li key={r}>{r}</li>)}</ul>
          </section>
          <section className="sg-detail-form" aria-label="New games">
            <h2 className="sg-h2" data-title-plain={kind === 'chess' ? '1' : undefined}>New games</h2>
            <CreatePanel game={game} daa={body?.virtual_daa_score} />
          </section>
        </div>
      )}
    </main>
  );
}
