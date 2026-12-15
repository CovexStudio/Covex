// RaffleExploreCard.jsx - the raffle card in Explore, same uniform card as every covenant site.
import { Link } from 'react-router-dom';
import { ChainId } from '../../components/ChainId.jsx';
import RaffleArt from './RaffleArt.jsx';
import { kas, raffleFacts, raffleName } from './raffleMath.js';
import '../covenantSite.css';
import '../siteExploreCard.css';
import './raffle.css';

export default function RaffleExploreCard({ body, tier }) {
  const tpl = (body?.templates || []).find((t) => t?.kind === 'raffle');
  if (!tpl) return null;
  const rows = [...(tpl.instances?.active || []), ...(tpl.instances?.waiting || [])];
  const row = rows.find((r) => Number(r?.state?.phase) === 0) || rows[0] || (tpl.instances?.finished || [])[0] || null;
  const f = row ? raffleFacts(row) : null;
  const title = row ? raffleName(row) : 'Raffle';
  const status = !f ? 'One ticket could take the whole pool' : f.phase === 0 ? (f.tickets ? `Prize ${kas(f.prize)}, ${f.tickets} ${f.tickets === 1 ? 'ticket' : 'tickets'} sold` : `${kas(f.ticket)} a ticket, New Year draw`) : f.phase === 5 ? `Winner paid ${kas(f.prize)}` : 'Draw in progress';
  const to = row ? `/studio/c/raffle/${row.covenant_id}` : '/studio/c/raffle';
  return (
    <article className="cs-site cs-xcard rf-xcard" data-theme="raffle" data-game="raffle" data-covenant-id={row?.covenant_id} style={{ '--cs-accent': '#f5c25a' }}>
      <Link to={to} className="cs-xcard-cover" aria-label={`${title}: buy tickets`} tabIndex={-1}>
        <RaffleArt compact />
        <span className="cs-xcard-shade" aria-hidden="true" />
      </Link>
      <div className="cs-xcard-body">
        <h3 className="cs-xcard-title">{title}</h3>
        {row?.covenant_id ? <div className="cs-xcard-id"><ChainId value={row.covenant_id} kind="id" /></div> : null}
        <p className="cs-xcard-status">{status}</p>
        <Link to={to} className="cs-btn cs-btn-solid cs-btn-wide cs-xcard-cta">{f && f.phase === 0 ? 'Buy tickets' : 'Open the raffle'}</Link>
      </div>
    </article>
  );
}
