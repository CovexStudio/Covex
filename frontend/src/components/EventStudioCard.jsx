import { Link } from 'react-router-dom';
import { eventCardStatus, eventCardTvl } from '../lib/eventOrder.js';
import { servedEventPhoto } from '../lib/eventPhoto.js';
import { exploreCardFace } from '../lib/exploreCardFace.js';
import { creatorTierLabel } from './ExploreCardFacts.jsx';
import { cardCoverOf } from '../lib/eventBoard.js';
import { COVER_ARTS, CoverArt, coverCardTokens } from '../lib/studioCover.jsx';

// Washes are the fallback when a card has no photograph. Every event uses the
// same chrome: creator at the top right, lock amount at the bottom left, status
// at the bottom right.
const WASH = {
  vault: 'radial-gradient(55% 48% at 50% 12%, #ffe7a3 0%, #e0a020 22%, #6b3a08 48%, #120c06 78%)',
  gold: 'linear-gradient(145deg, #3a2a08 0%, #8a6414 38%, #1a1206 100%)',
  kaspa: 'radial-gradient(80% 70% at 0% 0%, #49eacb 0%, #0e6e62 28%, #071614 70%)',
  ember: 'radial-gradient(80% 70% at 80% 100%, #fb923c 0%, #9a3412 36%, #1c0a05 72%)',
  dusk: 'linear-gradient(155deg, #2a0a4a 0%, #7c3aed 34%, #9a3412 68%, #140810 100%)',
  forest: 'radial-gradient(80% 80% at 100% 0%, #4ade80 0%, #166534 40%, #021208 78%)',
  crimson: 'radial-gradient(70% 60% at 50% 100%, #f87171 0%, #991b1b 42%, #1a0505 78%)',
  violet: 'linear-gradient(160deg, #2e1064 0%, #7e22ce 45%, #111018 100%)',
  ocean: 'radial-gradient(90% 80% at 0% 20%, #38bdf8 0%, #1d4ed8 40%, #020617 78%)',
  rose: 'linear-gradient(135deg, #4a044e 0%, #be185d 42%, #1f0a12 100%)',
  arctic: 'linear-gradient(180deg, #1e293b 0%, #64748b 42%, #0b1220 100%)',
  horizon: 'linear-gradient(180deg, #020617 0%, #0f766e 62%, #042f2e 100%)',
  neon: 'radial-gradient(40% 40% at 12% 88%, #a3e635 0%, rgba(6,9,6,0) 70%), radial-gradient(40% 36% at 88% 8%, #22d3ee 0%, rgba(6,9,6,0) 72%), #060906',
  storm: 'linear-gradient(115deg, #0b1220 0%, #334155 42%, #082f49 100%)',
};

const SHELL = 'group relative flex h-full min-h-[13.5rem] w-full overflow-hidden rounded-2xl border border-white/14 text-left shadow-none outline-none transition-[transform,border-color] duration-200 ease-out hover:-translate-y-0.5 hover:border-white/40 focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-0 focus-visible:outline-[#f7f8fa] sm:min-h-[16rem] xl:min-h-[18rem]';

function Photo({ src }) {
  if (!src) return null;
  return <img src={src} alt="" aria-hidden="true" className="absolute inset-0 h-full w-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.04]" />;
}

function Hook({ children }) {
  return <p className="mt-2 line-clamp-2 text-[14px] leading-snug text-[#f7f8fa]/90">{children}</p>;
}

// Owner rule t55u: no house page names. Cards use their own picture or a wash.
const NAMED_WASH = {};

function washFor(name) {
  if (NAMED_WASH[name]) return WASH[NAMED_WASH[name]];
  const keys = Object.keys(WASH);
  let hash = 0;
  for (const char of name) hash = (hash * 33 + char.charCodeAt(0)) >>> 0;
  return WASH[keys[hash % keys.length]];
}

// Real photographs. A card uses one of these whenever the Studio page did not
// save its own picture, so the board is never a flat colour.
// Owner rule t55u: no house page names. Cards use their own picture or a wash.
const NAMED_ART = {};

export function namedEventArt(name, image) {
  const photo = artFor(name, image);
  if (!photo || photo.split('?')[0] === '/explore/covenant.jpg') return '';
  return photo;
}

function artFor(name, image) {
  const given = String(image || '').trim();
  const path = given.split('?')[0];
  let chosen = '/explore/covenant.jpg';
  if (given.startsWith('data:image/')) chosen = given;
  else if (given.charAt(0) === '/' && given.charAt(1) !== '/' && path !== '/explore/covenant.jpg') chosen = given;
  else if (NAMED_ART[name]) chosen = NAMED_ART[name];
  else {
    const text = String(name || '').toLowerCase();
    if (/77000/.test(text)) chosen = '/fomc-bg.jpg';
    else if (/78,?000|fomc/.test(text)) chosen = '/explore/fomc-chamber.jpg';
    else if (/bitcoin|\bbtc\b/.test(text)) chosen = '/explore/btc-highway.jpg';
    else if (/2600|2,600/.test(text)) chosen = '/explore/eth-glass.jpg';
    else if (/ethereum|\beth\b/.test(text)) chosen = '/bg-eth.jpg';
    else if (/chess/.test(text)) chosen = '/event-photos/chess-start.png';
    else if (/checker/.test(text)) chosen = '/bg-checkers.jpg';
    else if (/draw|ticket|raffle/.test(text)) chosen = '/explore/draw.jpg';
    else if (/ath|high/.test(text)) chosen = '/ath-bg.jpg';
    else if (/kaspa|\bkas\b/.test(text)) chosen = '/bg-kas.jpg';
  }
  return servedEventPhoto(chosen);
}

const TITLE_CLASS = 'text-[15px] font-semibold leading-snug text-[#f7f8fa] sm:text-[20px]';
const OVERLAY_CLASS = 'pointer-events-none absolute inset-0 bg-gradient-to-t from-[#05050a]/88 via-[#05050a]/36 to-transparent';

// The only two tags on an event card: the creator's tier (Max, Pro, Builder or Free) and the locked KAS.
// Both come from the data that orders Explore. An unpaid or lapsed creator reads Free.
const TAG = 'inline-flex min-h-[26px] items-center rounded-full bg-[#05070a]/65 px-2.5 text-[11px] font-bold uppercase leading-none tracking-[0.04em] text-[#f7f8fa] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.16)] backdrop-blur-md';

function CardTags({ tier, tvl, address }) {
  const label = creatorTierLabel(tier);
  return (
    <span data-event-chrome="tags" className="pointer-events-none absolute left-3 right-3 top-3 z-20 flex items-center justify-between gap-2 sm:left-4 sm:right-4 sm:top-4">
      <span data-event-tier={label.toUpperCase()} title={String(address || '').trim() || undefined} className={TAG}>{label}</span>
      <span data-event-chrome="tvl" className={`${TAG} tabular-nums`}>{tvl}</span>
    </span>
  );
}

function LiveStrip({ live }) {
  const meter = live?.meter;
  const facts = Array.isArray(live?.facts) ? live.facts.filter((row) => row && row.value) : [];
  if (!meter && !facts.length) return null;
  return (
    <div data-event-chrome="live" className="mt-auto min-w-0 pb-1">
      {meter ? (
        <div className="mb-3">
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[#c8c8cc]">Seats taken</p>
            <p className="text-[15px] font-semibold tabular-nums text-[#f7f8fa]">{meter.filled} / {meter.total}</p>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]" aria-hidden="true">
            <div className="h-full rounded-full bg-[#49eacb]" style={{ width: `${Math.max(0, Math.min(100, Number(meter.pct) || 0))}%` }} />
          </div>
        </div>
      ) : null}
      {facts.length ? (
        <div className={`grid gap-3 ${facts.length > 2 ? 'grid-cols-3' : facts.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
          {facts.map((row) => (
            <div key={`${row.label}:${row.value}`} className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#c8c8cc]">{row.label}</p>
              <p className="mt-1 truncate text-[15px] font-semibold tabular-nums text-[#f7f8fa] sm:text-[17px]">{row.value}</p>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

// A published page that opens with a Coin cover shows that cover here, drawn from the
// list row in the page's own colours and faces, instead of a photograph.
function CoverFace({ coverProps, name, hook, cover, tierOn }) {
  const art = COVER_ARTS.includes(coverProps.art) ? coverProps.art : 'seal';
  const kicker = String(coverProps.kicker || '').trim();
  const ledger = art === 'ledger';
  return (
    <>
      <div aria-hidden="true" className="cvx-cover-poster" data-cover-art={art}>
        <CoverArt art={art} facts={cover} monogram={String(name || '').trim().charAt(0).toUpperCase()} compact />
      </div>
      {ledger ? null : <div aria-hidden="true" className="pointer-events-none absolute inset-0" style={{ background: 'linear-gradient(to top, var(--tok-bg) 22%, color-mix(in srgb, var(--tok-bg) 72%, transparent) 50%, transparent 78%)' }} />}
      <div className="relative z-10 flex h-full flex-col justify-end px-5 pb-14 pt-6 sm:px-6 sm:pb-16">
        <div className={`min-w-0 ${tierOn ? 'pr-16' : ''}`}>
          {kicker ? <p className="text-[11px] uppercase tracking-[0.18em]" style={{ color: 'var(--tok-accent)', fontFamily: "'JetBrains Mono', ui-monospace, monospace" }}>{kicker}</p> : null}
          <h3 className="mt-2 line-clamp-2 text-[30px] leading-[1.02] sm:text-[36px]" style={{ color: 'var(--tok-text)', fontFamily: 'var(--tok-head-font, inherit)', fontWeight: 'var(--tok-head-weight, 700)', letterSpacing: 'var(--tok-head-track, -0.02em)' }}>{name}</h3>
          {hook ? <p className="mt-2 line-clamp-2 text-[14px] leading-snug" style={{ color: 'var(--tok-muted)' }}>{hook}</p> : null}
        </div>
      </div>
    </>
  );
}

export default function EventStudioCard({ to, name, hook, status, foot, image, creatorAddress, creatorTier, live, catalog, kind, cover = null, plain = false }) {
  const face = exploreCardFace({ catalog, name, live, kind });
  const coverProps = plain ? null : cardCoverOf(catalog?.blocks);
  const coverTokens = coverProps ? coverCardTokens(catalog?.root || {}) : null;
  // A lock with no Studio page stays a glass card. A stock photograph would
  // claim a website that was never published, and the old record rules read as lines.
  const bare = plain;
  const photo = bare || coverProps ? '' : artFor(name, image);
  const creator = String(creatorAddress || '').trim();
  const tierOn = true; // the tier and TVL tags always sit on the top edge
  const tvl = eventCardTvl(foot);
  const badge = eventCardStatus(status);
  const lockNote = String(foot || '').trim() === 'Reading the lock' ? 'Reading the lock' : undefined;
  const seats = live?.meter ? `${live.meter.filled} of ${live.meter.total} seats. ` : '';
  const facts = Array.isArray(live?.facts) ? live.facts.map((row) => `${row.label} ${row.value}`).join('. ') : '';
  const label = creator
    ? `${name}. Created by ${creator}${creatorTier ? `. ${creatorTier}` : ''}. ${seats}${facts}${facts ? '. ' : ''}${tvl}. ${badge}`
    : `${name}. ${seats}${facts}${facts ? '. ' : ''}${tvl}. ${badge}`;
  const shell = SHELL;
  const plate = coverTokens ? coverTokens['--tok-bg'] : photo ? '#05050a' : null;
  return (
    <Link
      to={to}
      aria-label={label}
      data-event-face={face.id}
      data-event-plain={bare ? '1' : undefined}
      data-event-cover={coverProps ? '1' : undefined}
      className={plate == null ? `${shell} covex-blur-plate` : shell}
      style={{ ...(coverTokens || {}), ...(coverProps ? { minHeight: '21rem' } : {}), ...(plate ? { background: plate } : {}), ['--event-accent']: face.accent }}
    >
      {coverProps ? (
        <CoverFace coverProps={coverProps} name={name} hook={String(coverProps.lede || '').trim() || String(catalog?.description || '').trim() || hook} cover={cover} tierOn={tierOn} />
      ) : bare ? (
        <>
          <div aria-hidden="true" className="pointer-events-none absolute inset-0" style={{ background: `radial-gradient(85% 70% at 100% 0%, ${face.accent}24, transparent 62%)` }} />
          <div className="relative z-10 flex h-full flex-col px-5 pb-14 pt-14 sm:px-6 sm:pb-16 sm:pt-16">
            <div className="min-w-0">
              <h3 className="line-clamp-3 text-[24px] font-semibold leading-[1.08] tracking-tight text-[#f7f8fa] sm:text-[28px]">{name}</h3>
              {hook ? <p className="mt-3 line-clamp-3 text-[14px] leading-snug text-[#f7f8fa]/80">{hook}</p> : null}
            </div>
            <p data-event-chrome="invite" className="mt-auto pt-5 text-[13px] font-semibold" style={{ color: face.accent }}>{face.invite}</p>
          </div>
        </>
      ) : (
        <>
          <Photo src={photo} />
          <div aria-hidden="true" className={OVERLAY_CLASS} />
          <div className={`relative z-10 flex h-full flex-col px-3 pb-11 sm:px-5 sm:pb-14 ${tierOn ? 'pt-12 sm:pt-14' : 'pt-8 sm:pt-11'}`}>
            <div className={`min-w-0 ${tierOn ? 'pr-16' : 'pr-2'}`}>
              <h3 className={TITLE_CLASS}>{name}</h3>
              <Hook>{hook}</Hook>
            </div>
            <LiveStrip live={live} />
          </div>
        </>
      )}
      <CardTags tier={creatorTier} tvl={tvl} address={creator} />
    </Link>
  );
}
