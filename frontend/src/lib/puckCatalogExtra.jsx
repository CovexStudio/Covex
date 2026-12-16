import SignedPriceView from '../components/SignedPriceView.jsx';
// Extra Studio blocks: the visual range of a serious page builder, still allowlisted.
// Every CTA must use the ctaClick passed in so there is still one postMessage shape.
// Links are https only. Images are uploaded https only. No creator HTML/JS.

import { useState } from 'react';
import { Link } from 'react-router-dom';
import Badge from '@/components/ui/Badge';
import { SPEND_OPCODES } from './covenantOpcodes.js';
import { opcodeChipControl, opcodeChipPaths, opcodeNamesForTool, opcodeSpendClick, resolveLiveCta } from './opcodeSpend.js';
import { opcodeBoardItems } from './studioLogic.js';
import StudioLogicStage from '../components/StudioLogicStage.jsx';
import { pageSpendClosedReason } from './pageSpend.js';
import LazyQRCode from '../components/LazyQRCode.jsx';
import { studioDisplaySentence, ticketDepositClosed } from './eventWebsite.js';
import { imageField } from './puckFieldFactories.jsx';
import { isUploadedImg } from './uploadedImage.js';
import { liveShown, resolveTokens } from './puckShared.jsx';
import { EMPTY_MARK } from '../siteRules.js';
import { liveStatusProps } from './liveStatus.js';
import { formatDuration, secondsBetweenDaa } from './daa.js';
import { SWITCH_AMOUNT_CHIPS, SWITCH_DAY_CHIPS, markSwitchAct } from './switchPage.js';
import { CHESSCOM_FRAME } from './chessComPieces.js';
import NamesBoard from '../components/NamesBoard.jsx';
import { lazy, Suspense } from 'react';
import { useChessHall } from '../components/chessHallContext.js';
import { useTttHall } from '../components/tttHallContext.js';
import ChessMiniBoard from '../components/ChessMiniBoard.jsx';
import { siteUrl } from './siteOrigin.js';

const ChessHallBoard = lazy(() => import('../components/ChessHall.jsx').then((mod) => ({ default: mod.ChessHallBoard })));
const ChessHallLobby = lazy(() => import('../components/ChessHall.jsx').then((mod) => ({ default: mod.ChessHallLobby })));
const ChessHallClaim = lazy(() => import('../components/ChessHall.jsx').then((mod) => ({ default: mod.ChessHallClaim })));
const ChessHallMoves = lazy(() => import('../components/ChessHall.jsx').then((mod) => ({ default: mod.ChessHallMoves })));
const TttHallBoard = lazy(() => import('../components/TicTacToeHall.jsx').then((mod) => ({ default: mod.TttHallBoard })));
const TttHallLobby = lazy(() => import('../components/TicTacToeHall.jsx').then((mod) => ({ default: mod.TttHallLobby })));
const TttHallClaim = lazy(() => import('../components/TicTacToeHall.jsx').then((mod) => ({ default: mod.TttHallClaim })));
const TttHallMoves = lazy(() => import('../components/TicTacToeHall.jsx').then((mod) => ({ default: mod.TttHallMoves })));

const INSERT_HINT = 'Drag from the Studio sidebar';


function wrap(children, extra = '') {
  return <div className={`cvx-block ${extra}`}>{children}</div>;
}

function ChessBoardPreview() {
  return (
    <div className="mx-auto max-w-[min(92vw,560px)]">
      <ChessMiniBoard />
    </div>
  );
}



function ProofBarView({ caption, puck }) {
  const live = puck?.metadata?.live || {};
  const addr = live.p2sh_address || live.address || '';
  const locked = live.total_locked || live.amount_kaspa || '';
  const [showQr, setShowQr] = useState(false);
  const note = liveShown(caption, live);
  return (
    <div className="cvx-proof-bar" data-studio-block="proof-bar">
      {addr && showQr ? (
        <div className="cvx-proof-bar-qr rounded-lg bg-white p-2" data-studio-block="proof-qr">
          <LazyQRCode value={addr} size={192} bgColor="#ffffff" fgColor="#04120e" />
          <button
            type="button"
            className="mt-2 min-h-11 w-full rounded-xl border border-black/15 px-3 text-[12px] font-semibold text-[#04120e]"
            aria-label="Hide the lock address QR code"
            onClick={() => setShowQr(false)}
          >
            Hide QR
          </button>
          <p className="mt-2 max-w-[12rem] text-[11px] leading-snug text-[#04120e]/80">This is a script address. Send only if the page says so.</p>
        </div>
      ) : addr ? (
        <button
          type="button"
          className="min-h-11 rounded-xl border border-white/15 px-3 text-[12px] font-semibold text-[#f7f8fa]"
          aria-label="Show the lock address as a QR code"
          onClick={() => setShowQr(true)}
        >
          Show QR
        </button>
      ) : null}
      <div>
        <p className="cvx-proof-bar-kicker">On Kaspa</p>
        <p className="cvx-proof-bar-addr">{addr || 'Address lands after this lock is funded.'}</p>
      </div>
      <dl>
        {locked ? <div><dt>Locked</dt><dd>{String(locked)}</dd></div> : null}
      </dl>
      {note ? <p className="cvx-proof-bar-note">{note}</p> : null}
    </div>
  );
}

function chipClass(on) {
  return on
    ? 'min-h-11 rounded-xl bg-[#49eacb] px-3 text-sm font-semibold text-black'
    : 'min-h-11 rounded-xl border border-white/15 px-3 text-sm font-semibold text-[#f7f8fa] light:text-slate-800 light:border-slate-200';
}

function SwitchBoardView({ title, helper, live, resolveTokens, ctaClick, Button }) {
  const [stake, setStake] = useState(String(live?.switch_stake || '1'));
  const [days, setDays] = useState('7');
  const [daa, setDaa] = useState(live?.switch_lock_daa ? String(live.switch_lock_daa) : '');
  const [mode, setMode] = useState('days');
  const [heir, setHeir] = useState(String(live?.switch_heir || ''));
  const locked = Number(live?.amount_kaspa);
  const liveLock = Number.isFinite(locked) && locked > 0;
  const tip = Number(live?.tip_daa);
  const fire = (act) => (event) => {
    markSwitchAct(act);
    const root = event.currentTarget.closest('[data-switch-board="1"]');
    if (root) {
      root.setAttribute('data-pending-act', act);
      root.setAttribute('data-wait-mode', mode);
    }
    ctaClick('interact', 'yes', '', live)(event);
  };
  return (
    <div
      className="cvx-switch-board"
      data-switch-board="1"
      data-live-board="1"
      data-pending-act="arm"
      data-wait-mode={mode}
    >
      <p className="text-[11px] uppercase tracking-[0.16em] font-semibold text-[#49eacb]">{resolveTokens(title, live)}</p>
      <p className="mt-1 text-[22px] font-semibold tracking-tight text-[#f7f8fa] light:text-slate-900">
        {liveLock ? `${locked} KAS on this switch` : 'Arm a switch'}
      </p>
      {helper ? <p className="mt-1 text-sm cvx-body leading-relaxed">{resolveTokens(helper, live)}</p> : null}
      <label className="cvx-switch-label" htmlFor="studio-switch-heir">Heir address</label>
      <input
        id="studio-switch-heir"
        name="heir"
        value={heir}
        onChange={(e) => setHeir(e.target.value)}
        placeholder="kaspa:q..."
        autoComplete="off"
        spellCheck={false}
        className="cvx-switch-input"
      />
      <p className="cvx-switch-label">Amount (KAS)</p>
      <div className="flex flex-wrap gap-2">
        {SWITCH_AMOUNT_CHIPS.map((chip) => (
          <label key={chip} className={`${chipClass(stake === chip)} inline-flex items-center justify-center cursor-pointer`}>
            <input type="radio" name="studio-switch-stake-chip" className="sr-only" checked={stake === chip} onChange={() => setStake(chip)} />
            {chip}
          </label>
        ))}
      </div>
      <input name="stake" value={stake} onChange={(e) => setStake(e.target.value)} inputMode="decimal" className="cvx-switch-input" />
      <div className="flex flex-wrap gap-2">
        <label className={`${chipClass(mode === 'days')} inline-flex items-center justify-center cursor-pointer`}>
          <input type="radio" name="studio-switch-wait" className="sr-only" checked={mode === 'days'} onChange={() => setMode('days')} />
          Wait in days
        </label>
        <label className={`${chipClass(mode === 'daa')} inline-flex items-center justify-center cursor-pointer`}>
          <input type="radio" name="studio-switch-wait" className="sr-only" checked={mode === 'daa'} onChange={() => setMode('daa')} />
          Wait at a DAA score
        </label>
      </div>
      {mode === 'days' ? (
        <>
          <div className="flex flex-wrap gap-2">
            {SWITCH_DAY_CHIPS.map((chip) => (
              <label key={chip} className={`${chipClass(days === chip)} inline-flex items-center justify-center cursor-pointer`}>
                <input type="radio" name="studio-switch-days-chip" className="sr-only" checked={days === chip} onChange={() => setDays(chip)} />
                {chip}
              </label>
            ))}
          </div>
          <input name="days" value={days} onChange={(e) => setDays(e.target.value)} inputMode="numeric" className="cvx-switch-input" />
          <input type="hidden" name="daa" value={daa} />
        </>
      ) : (
        <>
          <input name="daa" value={daa} onChange={(e) => setDaa(e.target.value)} inputMode="numeric" className="cvx-switch-input" placeholder="Heir DAA score" />
          <input type="hidden" name="days" value={days} />
        </>
      )}
      {Number.isFinite(tip) && tip > 0 ? (
        <p className="text-[12px] cvx-muted">Live DAA tip {tip.toLocaleString()}</p>
      ) : null}
      <div className="flex flex-wrap gap-2 pt-1">
        <Button variant="kaspa" onClick={fire('arm')}>Arm a switch</Button>
        {liveLock ? (
          <>
            <Button variant="glass" onClick={fire('renew')}>I am still here</Button>
            <Button variant="glass" onClick={fire('owner')}>Owner take</Button>
            <Button variant="glass" onClick={fire('heir')}>Heir take</Button>
          </>
        ) : null}
      </div>
    </div>
  );
}

export const EXTRA_PAGE_BLOCKS = [
  { id: 'NavBar', name: 'Top navigation', oneLiner: 'Wordmark plus up to four https links. Never a fund destination.', category: 'Chrome', insertHint: INSERT_HINT },
  { id: 'AnnouncementBar', name: 'Announcement bar', oneLiner: 'Thin top strip for a short status line. Supports live tokens.', category: 'Chrome', insertHint: INSERT_HINT },
  { id: 'KindHeader', name: 'Atlas kind header', oneLiner: 'Title and reality line from the Atlas roster for this lock.', category: 'Atlas', insertHint: INSERT_HINT },
  { id: 'OpcodeChipBar', name: 'Opcode chips', oneLiner: 'Every opcode walked from the redeem script. Unknown bytes show as hex.', category: 'Atlas', insertHint: INSERT_HINT },
  { id: 'BranchList', name: 'Spend branches', oneLiner: 'The Atlas spend branches this lock actually has, with the opcode evidence.', category: 'Atlas', insertHint: INSERT_HINT },
  { id: 'ParamList', name: 'Lock parameters', oneLiner: 'Roles the Atlas records for this kind (keys, hashes, DAA, sequence).', category: 'Atlas', insertHint: INSERT_HINT },
  { id: 'AtlasStatusRow', name: 'Atlas status row', oneLiner: 'Mainnet / engine / panel flags from the Atlas, not from this page.', category: 'Atlas', insertHint: INSERT_HINT },
  { id: 'AddressCard', name: 'Covenant address card', oneLiner: 'Shows the indexed P2SH address. Copy only. Not a send form.', category: 'Atlas', insertHint: INSERT_HINT },
  { id: 'Callout', name: 'Callout', oneLiner: 'Info, caution, or danger note. Decorative. It does not move funds.', category: 'Content', insertHint: INSERT_HINT },
  { id: 'PullQuote', name: 'Pull quote', oneLiner: 'Large quoted line with optional attribution.', category: 'Content', insertHint: INSERT_HINT },
  { id: 'NumberedList', name: 'Steps', oneLiner: 'Ordered steps the creator types. Not a consensus path.', category: 'Content', insertHint: INSERT_HINT },
  { id: 'DefinitionList', name: 'Definition list', oneLiner: 'Term and meaning pairs, good for parameters in prose.', category: 'Content', insertHint: INSERT_HINT },
  { id: 'ChipRow', name: 'Chip row', oneLiner: 'A row of small labels.', category: 'Content', insertHint: INSERT_HINT },
  { id: 'Checklist', name: 'Checklist', oneLiner: 'Ticks and dashes. A picture of a list, not an on-chain state.', category: 'Content', insertHint: INSERT_HINT },
  { id: 'MetricGrid', name: 'Metric grid', oneLiner: 'Up to four figures. Tokens like {{total_locked}} resolve live.', category: 'Live data', insertHint: INSERT_HINT },
  { id: 'ProgressBar', name: 'Progress bar', oneLiner: 'A filled bar from two numbers or tokens.', category: 'Live data', insertHint: INSERT_HINT },
  { id: 'StatPair', name: 'Stat pair', oneLiner: 'Two figures side by side.', category: 'Live data', insertHint: INSERT_HINT },
  { id: 'ThreeColumns', name: 'Three columns', oneLiner: 'Three text columns. Stacks on a phone.', category: 'Layout', insertHint: INSERT_HINT },
  { id: 'CardGrid', name: 'Card grid', oneLiner: 'Two or three titled cards.', category: 'Layout', insertHint: INSERT_HINT },
  { id: 'SectionTitle', name: 'Section title', oneLiner: 'Eyebrow, heading, and a short lead.', category: 'Layout', insertHint: INSERT_HINT },
  { id: 'LinkRow', name: 'Link row', oneLiner: 'https links only. javascript: and relative URLs are dropped.', category: 'Social', insertHint: INSERT_HINT },
  { id: 'HeroMinimal', name: 'Minimal hero', oneLiner: 'Quiet headline plus one opcode-safe action button.', category: 'Hero', insertHint: INSERT_HINT },
  { id: 'DualPathCTA', name: 'Two-path actions', oneLiner: 'Claim and refund buttons. Destinations stay server-derived.', category: 'Actions', insertHint: INSERT_HINT },
  { id: 'StickyAction', name: 'Sticky action', oneLiner: 'A single full-width action button.', category: 'Actions', insertHint: INSERT_HINT },
  { id: 'CodePanel', name: 'Redeem hex panel', oneLiner: 'Shows the indexed redeem script as hex. Read-only.', category: 'Honesty', insertHint: INSERT_HINT },
  { id: 'NetworkPill', name: 'Network pill', oneLiner: 'The covenant network token, as a small badge.', category: 'Honesty', insertHint: INSERT_HINT },
  { id: 'SignedPrice', name: 'Live signed price', oneLiner: 'BTC-USD, ETH-USD or KAS-USD from the same-origin signed feed. Display only.', category: 'Live data', insertHint: INSERT_HINT },
  { id: 'BentoGrid', name: 'Bento grid', oneLiner: 'Four cards in a modern bento layout. First cell spans two columns on desktop.', category: 'Layout', insertHint: INSERT_HINT },
  { id: 'SplitHero', name: 'Split hero', oneLiner: 'Headline and an uploaded image side by side, plus one opcode-safe action.', category: 'Hero', insertHint: INSERT_HINT },
  { id: 'FeatureList', name: 'Feature list', oneLiner: 'Icon, title, and a short line. Stacks on a phone.', category: 'Content', insertHint: INSERT_HINT },
  { id: 'TeamGrid', name: 'People', oneLiner: 'Named people or roles. Display only. Not a signer list.', category: 'Content', insertHint: INSERT_HINT },
  { id: 'GradientHeading', name: 'Gradient heading', oneLiner: 'Large title with a mint-to-white gradient. Decorative.', category: 'Hero', insertHint: INSERT_HINT },
  { id: 'StatsBand', name: 'Stats band', oneLiner: 'Four full-width figures. Tokens like {{total_locked}} resolve live.', category: 'Live data', insertHint: INSERT_HINT },
  { id: 'ScreenshotFrame', name: 'Device frame', oneLiner: 'An uploaded image inside a phone or laptop chrome.', category: 'Media', insertHint: INSERT_HINT },
  { id: 'Breadcrumb', name: 'Breadcrumb', oneLiner: 'A trail of https links plus the current page name.', category: 'Chrome', insertHint: INSERT_HINT },
  { id: 'MegaFooter', name: 'Mega footer', oneLiner: 'Three columns of https links. javascript: and relative URLs are dropped.', category: 'Chrome', insertHint: INSERT_HINT },
  { id: 'Spotlight', name: 'Spotlight', oneLiner: 'A large quoted line on a mint wash. Decorative.', category: 'Content', insertHint: INSERT_HINT },
  { id: 'DaaGuide', name: 'DAA time guide', oneLiner: 'Shows the lock DAA, the deploy DAA, and an estimated wait. Consensus still uses the script.', category: 'Live data', insertHint: INSERT_HINT },
  { id: 'TicketBoard', name: 'Ticket board (live)', oneLiner: 'Every seat on a raffle lock. Sold seats name the owner. Open seats buy from this page.', category: 'Live data', insertHint: INSERT_HINT },
  { id: 'SwitchBoard', name: 'Switch board (live)', oneLiner: 'Amount, wait, and heir. Arm, stay present, or take the coin from this page.', category: 'Live data', insertHint: INSERT_HINT },
  { id: 'OutcomeBoard', name: 'Outcome board (live)', oneLiner: 'YES, NO, and refund for a two-path lock. Each button opens your wallet.', category: 'Live data', insertHint: INSERT_HINT },
  { id: 'ChessBoard', name: 'Clocked board (live)', oneLiner: 'Two seats, legal moves, DAA clocks. Your wallet signs the next ply. This page does not send KAS.', category: 'Live data', insertHint: INSERT_HINT },
  { id: 'ChessLobby', name: 'Table lobby (live)', oneLiner: 'Open a table, wait for the second lock, or lock an open table. Your wallet opens on the same click.', category: 'Live data', insertHint: INSERT_HINT },
  { id: 'ChessClaim', name: 'Winner claim (live)', oneLiner: 'Claim flag sends KAS after the clock. Resign and draw stay off.', category: 'Actions', insertHint: INSERT_HINT },
  { id: 'PoolLocks', name: 'Locks on this page', oneLiner: 'Every lock on this page. Each lock keeps its own script. This page does not send KAS.', category: 'Honesty', insertHint: INSERT_HINT },
  { id: 'TicTacToeBoard', name: 'Grid board (live)', oneLiner: 'Two seats, three in a row. The waiting side receives 98 percent. Two percent stays in the house.', category: 'Live data', insertHint: INSERT_HINT },
  { id: 'TicTacToeLobby', name: 'Grid lobby (live)', oneLiner: 'Open a table or lock the matching KAS. Your wallet opens on the same click.', category: 'Live data', insertHint: INSERT_HINT },
  { id: 'TicTacToeClaim', name: 'Grid claim (live)', oneLiner: 'Claim 98 percent. Two percent hops into the house for the next game.', category: 'Actions', insertHint: INSERT_HINT },
  { id: 'NamesBoard', name: 'Inscribe .k (live)', oneLiner: 'Look up, inscribe, transfer, records, release, and directory for live .k names. Your wallet opens on the same click. The registry receives the posted tier. This page creator receives 1 extra KAS.', category: 'Live data', insertHint: INSERT_HINT },
  { id: 'TypeBlock', name: 'Type block', oneLiner: 'A heading or body with size, weight, and alignment. Tokens resolve live.', category: 'Content', insertHint: INSERT_HINT },
  { id: 'ButtonRow', name: 'Button row', oneLiner: 'Up to three opcode-safe actions in a row.', category: 'Actions', insertHint: INSERT_HINT },
  { id: 'SectionBand', name: 'Section band', oneLiner: 'A full-width section title with a tone. Place content blocks after it.', category: 'Layout', insertHint: INSERT_HINT },
  { id: 'CoverStage', name: 'Cover stage', oneLiner: 'Cinematic full-bleed hero with live chips and one opcode-safe action. Same-origin photo only.', category: 'Hero', insertHint: INSERT_HINT },
  { id: 'ProofBar', name: 'Proof bar', oneLiner: 'Lock address and locked amount in one strip. Copy only. Not a send form.', category: 'Honesty', insertHint: INSERT_HINT },
  { id: 'ShineCTA', name: 'Shine action', oneLiner: 'Primary spend button with a Magic UI shine. Wired to the first opcode tool on this lock. Your wallet opens on the same click.', category: 'Actions', insertHint: INSERT_HINT },
  { id: 'BeamCard', name: 'Beam card', oneLiner: 'A framed copy card with an animated Kaspa border. Decorative. It does not move funds.', category: 'Content', insertHint: INSERT_HINT },
];

export function extraStudioComponents({ ctaClick, resolveTokens, Button, isHttpsLink }) {
  const textList = (raw) => String(raw || '').split('\n').map((s) => s.trim()).filter(Boolean);

  function ChessBoardLive() {
    const hall = useChessHall();
    return (
      <div className="cvx-chess-board" data-chess-board="1" data-live-board="1">
        {hall ? (
          <Suspense fallback={<div className="chess-board-frame mx-auto max-w-[min(92vw,640px)]" style={{ background: CHESSCOM_FRAME, aspectRatio: '1 / 1' }} />}>
            <div className="cvx-chess-arena">
              <div className="cvx-chess-arena-board">
                <ChessHallBoard />
              </div>
              <div className="cvx-chess-arena-side">
                <ChessHallLobby />
                <ChessHallClaim />
                <ChessHallMoves />
              </div>
            </div>
          </Suspense>
        ) : <ChessBoardPreview />}
      </div>
    );
  }
  function ChessLobbyLive({ title, puck }) {
    const live = puck?.metadata?.live || {};
    const hall = useChessHall();
    if (hall) return null;
    return (
      <div data-chess-lobby="1">
        {title ? <p className="mb-3 text-[11px] uppercase tracking-[0.16em] font-semibold text-[#49eacb]">{resolveTokens(title, live)}</p> : null}
        <p className="text-sm cvx-body">Lobby is live on the published hall. Open a seat, wait, or sit.</p>
      </div>
    );
  }
  function PoolLocksLive({ title, puck }) {
    const live = puck?.metadata?.live || {};
    const primary = String(live.p2sh_address || '').trim();
    const extras = Array.isArray(live.device_locks) ? live.device_locks : [];
    const rows = [];
    if (primary) rows.push({ name: 'This lock', address: primary });
    for (const lock of extras) {
      const address = String(lock?.address || '').trim();
      const name = String(lock?.name || 'Script').trim() || 'Script';
      if (address && address !== primary) rows.push({ name, address });
    }
    return (
      <div data-pool-locks="1">
        {title ? <p className="mb-2 text-[11px] uppercase tracking-[0.16em] font-semibold text-[#49eacb]">{resolveTokens(title, live)}</p> : null}
        <p className="text-sm leading-relaxed text-[#f7f8fa]">This page lists every lock here. Each lock keeps its own script. This page does not spend one lock to pay another. Add a lock on Build. This page does not send KAS.</p>
        {rows.length ? rows.slice(0, 8).map((row) => (
          <p key={row.address} className="mt-2 break-all text-sm text-[#f7f8fa]">{row.name}. {row.address}</p>
        )) : <p className="mt-2 text-sm text-[#f7f8fa]">No lock address is saved on this page yet.</p>}
        <p className="mt-3 flex flex-wrap gap-3 text-sm">
          <Link className="font-semibold text-[#49eacb]" to="/sandbox">Add a lock on Build</Link>
        </p>
      </div>
    );
  }
  function ChessClaimLive({ title, puck }) {
    const live = puck?.metadata?.live || {};
    const hall = useChessHall();
    if (hall) return null;
    return (
      <div data-chess-claim="1">
        {title ? <p className="mb-3 text-[11px] uppercase tracking-[0.16em] font-semibold text-[#49eacb]">{resolveTokens(title, live)}</p> : null}
        <p className="text-sm cvx-body">Claim win, flag, or resign from the live table.</p>
      </div>
    );
  }
  function TttBoardFrame() {
    return (
      <div className="mx-auto grid max-w-[16rem] grid-cols-3 gap-1.5" aria-hidden="true">
        {Array.from({ length: 9 }).map((_, i) => (
          <span key={i} className="aspect-square rounded-lg border border-white/10 bg-[#141820]" />
        ))}
      </div>
    );
  }
  function TttBoardLive({ title, helper, puck }) {
    const live = puck?.metadata?.live || {};
    const hall = useTttHall();
    return (
      <div id="ttt-board" data-ttt-board="1" data-live-board="1">
        <p className="text-[11px] uppercase tracking-[0.16em] font-semibold text-[#49eacb]">{resolveTokens(title, live)}</p>
        <p className="mt-1 text-sm cvx-body leading-relaxed">{resolveTokens(helper, live)}</p>
        <div className="mt-4">{hall ? <Suspense fallback={<TttBoardFrame />}><TttHallBoard /></Suspense> : <TttBoardFrame />}</div>
      </div>
    );
  }
  function TttLobbyLive({ title, puck }) {
    const live = puck?.metadata?.live || {};
    const hall = useTttHall();
    return (
      <div id="ttt-tables" data-ttt-lobby="1">
        <p className="mb-3 text-[11px] uppercase tracking-[0.16em] font-semibold text-[#49eacb]">{resolveTokens(title, live)}</p>
        {hall ? <Suspense fallback={<p className="text-sm cvx-body">Opening the lobby.</p>}><TttHallLobby /></Suspense> : <p className="text-sm cvx-body">Lobby is live on the published hall. Open a seat or sit.</p>}
      </div>
    );
  }
  function TttClaimLive({ title, puck }) {
    const live = puck?.metadata?.live || {};
    const hall = useTttHall();
    return (
      <div id="ttt-claim" data-ttt-claim="1">
        <p className="mb-3 text-[11px] uppercase tracking-[0.16em] font-semibold text-[#49eacb]">{resolveTokens(title, live)}</p>
        {hall ? (
          <>
            <Suspense fallback={null}>
              <TttHallClaim />
              <div className="mt-4"><TttHallMoves /></div>
            </Suspense>
          </>
        ) : <p className="text-sm cvx-body">Claim 98 percent. Two percent stays in the house.</p>}
      </div>
    );
  }

  return {
    NavBar: {
      label: 'Top navigation',
      fields: {
        brand: { type: 'text' },
        link1Label: { type: 'text' }, link1Href: { type: 'text' },
        link2Label: { type: 'text' }, link2Href: { type: 'text' },
        link3Label: { type: 'text' }, link3Href: { type: 'text' },
        ctaLabel: { type: 'text' },
      },
      defaultProps: { brand: '{{name}}', link1Label: '', link1Href: '', link2Label: '', link2Href: '', link3Label: '', link3Href: '', ctaLabel: 'Open' },
      render: ({ brand, link1Label, link1Href, link2Label, link2Href, link3Label, link3Href, ctaLabel, puck }) => {
        const live = puck?.metadata?.live || {};
        const links = [
          [link1Label, link1Href], [link2Label, link2Href], [link3Label, link3Href],
        ].filter(([l, h]) => l && isHttpsLink(h));
        return wrap(
          <div className="cvx-panel rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <span className="font-black text-white light:text-slate-900">{resolveTokens(brand, live)}</span>
            <nav className="flex flex-wrap items-center gap-4 text-sm">
              {links.map(([l, h]) => (
                <a key={h} href={h.trim()} className="cvx-body hover:text-kaspa-green" rel="noopener noreferrer" target="_blank">{resolveTokens(l, live)}</a>
              ))}
            </nav>
            {ctaLabel ? (() => {
              const fire = resolveLiveCta('interact', 'yes', live);
              return <Button variant="kaspa" onClick={ctaClick(fire.action, fire.outcome, null, live)}>{resolveTokens(ctaLabel, live)}</Button>;
            })() : null}
          </div>,
        );
      },
    },
    AnnouncementBar: {
      label: 'Announcement bar',
      fields: { text: { type: 'text' }, tone: { type: 'select', options: [{ label: 'Kaspa', value: 'kaspa' }, { label: 'Gold', value: 'gold' }, { label: 'Muted', value: 'muted' }] } },
      defaultProps: { text: '{{status}}, {{total_locked}} locked', tone: 'kaspa' },
      render: ({ text, tone, puck }) => {
        const live = puck?.metadata?.live || {};
        const cls = tone === 'gold' ? 'text-kaspa-gold' : tone === 'muted' ? 'cvx-faint' : 'text-kaspa-green';
        return wrap(<div className={`text-center text-[12px] font-semibold tracking-wide ${cls}`}>{resolveTokens(text, live)}</div>);
      },
    },
    KindHeader: {
      label: 'Atlas kind header',
      fields: {},
      defaultProps: {},
      render: ({ puck }) => {
        const live = puck?.metadata?.live || {};
        const k = live.opcodeKit?.atlasKind;
        const p = live.opcodeKit?.profile || live.profile;
        const title = k?.label || p?.title || 'Covenant';
        const reality = k?.reality || p?.summary || '';
        return wrap(
          <div className="cvx-panel rounded-2xl p-5">
            <p className="text-[10px] uppercase tracking-[0.14em] font-semibold cvx-muted mb-1">Atlas kind</p>
            <h2 className="text-2xl font-semibold tracking-tight cvx-title">{title}</h2>
            {reality ? <p className="cvx-body text-sm mt-2 leading-relaxed">{reality}</p> : null}
          </div>,
        );
      },
    },
    OpcodeChipBar: {
      label: 'Opcode chips',
      fields: {},
      defaultProps: {},
      render: ({ puck }) => {
        const live = puck?.metadata?.live || {};
        const ops = live.opcodeKit?.opcodes || [];
        if (!ops.length) {
          return wrap(<p className="text-xs cvx-faint">No redeem script on record, so no opcode chips.</p>);
        }
        const coverage = live.opcodeKit?.coverage;
        const tools = live.opcodeKit?.tools || [];
        const buttonCount = coverage?.wiredButtons ?? tools.length;
        const left = Array.isArray(coverage?.unwired) ? coverage.unwired.length : 0;
        const foot = coverage
          ? `${buttonCount} spend ${buttonCount === 1 ? 'button' : 'buttons'} from this script. ${coverage.engineExecutable} of ${coverage.opcodeCount} opcode bytes execute on the pinned engine.${left > 0 ? ` ${left} opcode${left === 1 ? '' : 's'} in this script ${left === 1 ? 'has' : 'have'} no button, because the page cannot sign that pattern yet.` : ' Every opcode in this script is part of a button.'}`
          : '';
        return wrap(
          <StudioLogicStage
            heading="Opcodes in this lock"
            lede="Each opcode in the redeem script is on this page. A green control opens your wallet. Every other opcode stays visible and does not move the coin."
            groups={opcodeBoardItems(ops, tools, (intent) => ctaClick(intent.action, intent.outcome, '', live))}
            foot={foot}
          />,
        );
      },
    },
    BranchList: {
      label: 'Spend branches',
      fields: {},
      defaultProps: {},
      render: ({ puck }) => {
        const live = puck?.metadata?.live || {};
        const tools = live.opcodeKit?.tools || [];
        const branches = live.opcodeKit?.atlasKind?.branches || [];
        if (tools.length) {
          return wrap(
            <ul className="space-y-2">
              {tools.map((t) => {
                const intent = opcodeSpendClick(t);
                const ops = (t.opcodes || []).join(', ');
                return (
                  <li key={t.id || t.label}>
                    <button
                      type="button"
                      data-opcode-tool={t.id || ''}
                      data-opcode-action={intent?.action || ''}
                      onClick={intent ? ctaClick(intent.action, intent.outcome, '', live) : undefined}
                      className="cvx-panel w-full min-h-11 rounded-xl p-3 text-left"
                    >
                      <p className="font-semibold text-white light:text-slate-900">{t.label}</p>
                      {t.helper ? <p className="text-xs text-[#f7f8fa] mt-1 leading-relaxed">{t.helper}</p> : null}
                      {ops ? <p className="text-[10px] font-mono text-[#49eacb] mt-1">{ops}</p> : null}
                    </button>
                  </li>
                );
              })}
            </ul>,
          );
        }
        const rows = branches.map((b) => ({ name: b.name, condition: b.condition, ops: '' }));
        if (!rows.length) return wrap(<p className="text-xs cvx-faint">No spend branch is derived for this lock.</p>);
        return wrap(
          <ul className="space-y-2">
            {rows.map((r) => (
              <li key={r.name} className="cvx-panel rounded-xl p-3">
                <p className="font-semibold text-white light:text-slate-900">{r.name}</p>
                <p className="text-xs cvx-body mt-1 leading-relaxed">{r.condition}</p>
                {r.ops ? <p className="text-[10px] font-mono text-kaspa-green mt-1">{r.ops}</p> : null}
              </li>
            ))}
          </ul>,
        );
      },
    },
    ParamList: {
      label: 'Lock parameters',
      fields: {},
      defaultProps: {},
      render: ({ puck }) => {
        const params = puck?.metadata?.live?.opcodeKit?.atlasKind?.params || [];
        if (!params.length) return wrap(<p className="text-xs cvx-faint">The Atlas records no parameters for this kind.</p>);
        return wrap(
          <dl className="cvx-panel rounded-2xl p-4 grid gap-2">
            {params.map((p, i) => (
              <div key={`${p.role || p.type}-${i}`} className="flex justify-between gap-3 text-sm">
                <dt className="font-mono text-kaspa-green">{p.role || p.type}</dt>
                <dd className="cvx-faint">{p.type}</dd>
              </div>
            ))}
          </dl>,
        );
      },
    },
    AtlasStatusRow: {
      label: 'Atlas status row',
      fields: {},
      defaultProps: {},
      render: ({ puck }) => {
        const status = puck?.metadata?.live?.opcodeKit?.atlasKind?.status;
        if (!status || typeof status !== 'object') {
          return wrap(<p className="text-xs cvx-faint">No Atlas status row for this kind.</p>);
        }
        return wrap(
          <div className="flex flex-wrap gap-2">
            {Object.entries(status).map(([k, v]) => (
              <Badge key={k} variant={v ? 'default' : 'outline'}>{k.replace(/_/g, ' ')}: {v ? 'yes' : 'no'}</Badge>
            ))}
          </div>,
        );
      },
    },
    AddressCard: {
      label: 'Covenant address card',
      fields: {},
      defaultProps: {},
      render: ({ puck }) => {
        const live = puck?.metadata?.live || {};
        const addr = live.p2sh_address || live.address || '';
        return wrap(
          <div className="flex flex-wrap items-start gap-4">
            {addr ? (
              <div className="rounded-xl bg-white p-2" data-studio-block="address-qr">
                <LazyQRCode value={addr} size={96} bgColor="#ffffff" fgColor="#04120e" />
              </div>
            ) : null}
            <div className="min-w-0 flex-1">
              <p className="text-[10px] uppercase tracking-widest font-bold cvx-faint">Lock address</p>
              <p className="font-mono text-xs break-all text-white light:text-slate-900 mt-1">{addr || 'Not on record'}</p>
              <p className="text-[11px] cvx-faint mt-2">This is the lock address. It is not a field you type a destination into.</p>
            </div>
          </div>,
        );
      },
    },
    Callout: {
      label: 'Callout',
      fields: {
        title: { type: 'text' },
        body: { type: 'textarea' },
        tone: { type: 'select', options: [{ label: 'Info', value: 'info' }, { label: 'Caution', value: 'caution' }, { label: 'Danger', value: 'danger' }] },
      },
      defaultProps: { title: 'Read this first', body: 'This page describes the lock. Consensus, not this card, moves the funds.', tone: 'info' },
      render: ({ title, body, tone, puck }) => {
        const live = puck?.metadata?.live || {};
        const border = tone === 'danger' ? 'border-rose-500/40' : tone === 'caution' ? 'border-amber-500/40' : 'border-kaspa-green/30';
        return wrap(
          <div className={`border-l-2 pl-4 ${border}`}>
            <p className="font-bold text-white light:text-slate-900">{resolveTokens(title, live)}</p>
            <p className="text-sm cvx-body mt-1 leading-relaxed">{resolveTokens(body, live)}</p>
          </div>,
        );
      },
    },
    PullQuote: {
      label: 'Pull quote',
      fields: { quote: { type: 'textarea' }, by: { type: 'text' } },
      defaultProps: { quote: 'Funds sit in a P2SH commitment until a valid spend lands.', by: '' },
      render: ({ quote, by, puck }) => {
        const live = puck?.metadata?.live || {};
        return wrap(
          <blockquote className="border-l-2 border-kaspa-green pl-4">
            <p className="text-lg font-semibold text-white light:text-slate-900 leading-snug">{resolveTokens(quote, live)}</p>
            {by ? <footer className="text-xs cvx-faint mt-2">{resolveTokens(by, live)}</footer> : null}
          </blockquote>,
        );
      },
    },
    NumberedList: {
      label: 'Steps',
      fields: { items: { type: 'textarea', label: 'One item per line' } },
      defaultProps: { items: 'Connect a wallet\nSatisfy the lock\nBroadcast the spend' },
      render: ({ items, puck }) => {
        const live = puck?.metadata?.live || {};
        const rows = textList(items);
        return wrap(
          <div className="border-t border-white/10 cvx-body text-sm">
            {rows.map((row, i) => <p key={i} className="border-b border-white/10 py-2">{resolveTokens(row, live)}</p>)}
          </div>,
        );
      },
    },
    DefinitionList: {
      label: 'Definition list',
      fields: { items: { type: 'textarea', label: 'term | meaning, one per line' } },
      defaultProps: { items: 'Lock | What consensus checks\nPage | What this page shows' },
      render: ({ items, puck }) => {
        const live = puck?.metadata?.live || {};
        const rows = textList(items).map((line) => {
          const [t, ...rest] = line.split('|');
          return [t.trim(), rest.join('|').trim()];
        });
        return wrap(
          <dl className="space-y-2">
            {rows.map(([t, m]) => (
              <div key={t}>
                <dt className="font-semibold text-white light:text-slate-900">{resolveTokens(t, live)}</dt>
                <dd className="text-sm cvx-body">{resolveTokens(m, live)}</dd>
              </div>
            ))}
          </dl>,
        );
      },
    },
    ChipRow: {
      label: 'Chip row',
      fields: { items: { type: 'textarea', label: 'One chip per line' } },
      defaultProps: { items: '{{status}}\n{{total_locked}}' },
      render: ({ items, puck }) => {
        const live = puck?.metadata?.live || {};
        return wrap(
          <div className="flex flex-wrap gap-1.5">
            {textList(items).map((row, i) => {
              const shown = resolveTokens(row, live);
              const status = liveStatusProps('', shown);
              return (
                <span key={i} className="text-[11px] px-2 py-0.5 rounded-full border border-white/15 light:border-slate-200 cvx-body" {...(status || {})}>{shown}</span>
              );
            })}
          </div>,
        );
      },
    },
    Checklist: {
      label: 'Checklist',
      fields: { items: { type: 'textarea', label: 'Use [x] or [ ] at the start of a line' } },
      defaultProps: { items: '[x] Script on chain\n[ ] You have verified the address yourself' },
      render: ({ items, puck }) => {
        const live = puck?.metadata?.live || {};
        const rows = textList(items).map((line) => {
          const done = /^\s*\[x\]/i.test(line);
          return { done, text: line.replace(/^\s*\[(x| )\]\s*/i, '') };
        });
        return wrap(
          <ul className="space-y-1.5 text-sm">
            {rows.map((r, i) => (
              <li key={i} className="flex gap-2">
                <span className={r.done ? 'text-kaspa-green' : 'cvx-faint'}>{r.done ? 'yes' : 'no'}</span>
                <span className="cvx-body">{resolveTokens(r.text, live)}</span>
              </li>
            ))}
          </ul>,
        );
      },
    },
    MetricGrid: {
      label: 'Metric grid',
      fields: {
        aLabel: { type: 'text' }, aValue: { type: 'text' },
        bLabel: { type: 'text' }, bValue: { type: 'text' },
        cLabel: { type: 'text' }, cValue: { type: 'text' },
        dLabel: { type: 'text' }, dValue: { type: 'text' },
      },
      defaultProps: {
        aLabel: 'Locked', aValue: '{{total_locked}}',
        bLabel: 'Status', bValue: '{{status}}',
        cLabel: 'DAA', cValue: '{{tip_daa}}',
        dLabel: 'Actions', dValue: '{{tx_count}}',
      },
      render: (props) => {
        const live = props.puck?.metadata?.live || {};
        const cells = [
          [props.aLabel, props.aValue], [props.bLabel, props.bValue],
          [props.cLabel, props.cValue], [props.dLabel, props.dValue],
        ].filter(([l]) => l);
        return wrap(
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {cells.map(([l, v]) => (
              <div key={l} className="cvx-panel rounded-2xl p-4">
                <p className="text-[10px] uppercase tracking-[0.14em] cvx-muted">{resolveTokens(l, live)}</p>
                <p className="text-lg font-semibold tracking-tight cvx-title mt-1">{resolveTokens(v, live)}</p>
              </div>
            ))}
          </div>,
        );
      },
    },
    ProgressBar: {
      label: 'Progress bar',
      fields: { label: { type: 'text' }, value: { type: 'text' }, max: { type: 'text' } },
      defaultProps: { label: 'Fill', value: '{{amount_kaspa}}', max: '100' },
      render: ({ label, value, max, puck }) => {
        const live = puck?.metadata?.live || {};
        const n = parseFloat(String(resolveTokens(String(value), live)).replace(/[^0-9.-]/g, '')) || 0;
        const m = parseFloat(String(resolveTokens(String(max), live)).replace(/[^0-9.-]/g, '')) || 1;
        const pct = Math.max(0, Math.min(100, (n / m) * 100));
        return wrap(
          <div>
            <p className="text-xs cvx-faint mb-1">{resolveTokens(label, live)}</p>
            <div className="h-2 rounded-full bg-white/10 light:bg-slate-200 overflow-hidden">
              <div className="h-full bg-kaspa-green" style={{ width: `${pct}%` }} />
            </div>
          </div>,
        );
      },
    },
    StatPair: {
      label: 'Stat pair',
      fields: { leftLabel: { type: 'text' }, leftValue: { type: 'text' }, rightLabel: { type: 'text' }, rightValue: { type: 'text' } },
      defaultProps: { leftLabel: 'Locked', leftValue: '{{total_locked}}', rightLabel: 'Status', rightValue: '{{status}}' },
      render: ({ leftLabel, leftValue, rightLabel, rightValue, puck }) => {
        const live = puck?.metadata?.live || {};
        return wrap(
          <div className="grid grid-cols-2 gap-3">
            {[[leftLabel, leftValue], [rightLabel, rightValue]].map(([l, v]) => (
              <div key={l} className="cvx-panel rounded-2xl p-4">
                <p className="text-[10px] uppercase tracking-[0.14em] cvx-muted">{resolveTokens(l, live)}</p>
                <p className="text-xl font-semibold tracking-tight cvx-title">{resolveTokens(v, live)}</p>
              </div>
            ))}
          </div>,
        );
      },
    },
    ThreeColumns: {
      label: 'Three columns',
      fields: { left: { type: 'textarea' }, mid: { type: 'textarea' }, right: { type: 'textarea' } },
      defaultProps: { left: 'Left', mid: 'Middle', right: 'Right' },
      render: ({ left, mid, right, puck }) => {
        const live = puck?.metadata?.live || {};
        return wrap(
          <div className="grid md:grid-cols-3 gap-4">
            {[left, mid, right].map((t, i) => (
              <p key={i} className="cvx-body text-sm leading-relaxed">{resolveTokens(t, live)}</p>
            ))}
          </div>,
        );
      },
    },
    CardGrid: {
      label: 'Card grid',
      fields: {
        aTitle: { type: 'text' }, aBody: { type: 'textarea' },
        bTitle: { type: 'text' }, bBody: { type: 'textarea' },
        cTitle: { type: 'text' }, cBody: { type: 'textarea' },
      },
      defaultProps: { aTitle: 'Script', aBody: 'What consensus checks.', bTitle: 'Page', bBody: 'What visitors read.', cTitle: 'Spend', cBody: 'What the opcodes allow.' },
      render: (props) => {
        const live = props.puck?.metadata?.live || {};
        const cards = [
          [props.aTitle, props.aBody], [props.bTitle, props.bBody], [props.cTitle, props.cBody],
        ].filter(([t]) => t);
        return wrap(
          <div className="grid md:grid-cols-3 gap-3">
            {cards.map(([t, b]) => (
              <div key={t} className="cvx-panel rounded-2xl p-4">
                <p className="font-bold text-white light:text-slate-900">{resolveTokens(t, live)}</p>
                <p className="text-sm cvx-body mt-1 leading-relaxed">{resolveTokens(b, live)}</p>
              </div>
            ))}
          </div>,
        );
      },
    },
    SectionTitle: {
      label: 'Section title',
      fields: { eyebrow: { type: 'text' }, title: { type: 'text' }, lead: { type: 'textarea' } },
      defaultProps: { eyebrow: 'Covenant', title: '{{name}}', lead: '' },
      render: ({ eyebrow, title, lead, puck }) => {
        const live = puck?.metadata?.live || {};
        return wrap(
          <div>
            {eyebrow ? <p className="text-[10px] uppercase tracking-widest font-bold text-kaspa-green mb-1">{resolveTokens(eyebrow, live)}</p> : null}
            <h2 className="text-2xl font-black text-white light:text-slate-900">{resolveTokens(title, live)}</h2>
            {lead ? <p className="cvx-body mt-2 max-w-2xl">{resolveTokens(lead, live)}</p> : null}
          </div>,
        );
      },
    },
    LinkRow: {
      label: 'Link row',
      fields: {
        aLabel: { type: 'text' }, aHref: { type: 'text' },
        bLabel: { type: 'text' }, bHref: { type: 'text' },
        cLabel: { type: 'text' }, cHref: { type: 'text' },
      },
      defaultProps: { aLabel: '', aHref: '', bLabel: '', bHref: '', cLabel: '', cHref: '' },
      render: (props) => {
        const live = props.puck?.metadata?.live || {};
        const links = [[props.aLabel, props.aHref], [props.bLabel, props.bHref], [props.cLabel, props.cHref]]
          .filter(([l, h]) => l && isHttpsLink(h));
        if (!links.length) return wrap(<p className="text-xs cvx-faint">Add https links. Other schemes are dropped.</p>);
        return wrap(
          <div className="flex flex-wrap gap-4 text-sm">
            {links.map(([l, h]) => (
              <a key={h} href={h.trim()} className="text-kaspa-green font-semibold" rel="noopener noreferrer" target="_blank">{resolveTokens(l, live)}</a>
            ))}
          </div>,
        );
      },
    },
    HeroMinimal: {
      label: 'Minimal hero',
      fields: { title: { type: 'text' }, subtitle: { type: 'textarea' }, ctaLabel: { type: 'text' } },
      defaultProps: { title: '{{name}}', subtitle: '{{total_locked}} locked on Kaspa', ctaLabel: 'Open' },
      render: ({ title, subtitle, ctaLabel, puck }) => {
        const live = puck?.metadata?.live || {};
        const fire = resolveLiveCta('interact', 'yes', live);
        return wrap(
          <div className="py-10 text-center">
            <h1 className="text-4xl font-black text-white light:text-slate-900">{resolveTokens(title, live)}</h1>
            {subtitle ? <p className="cvx-body mt-3">{resolveTokens(subtitle, live)}</p> : null}
            {ctaLabel ? (
              <div className="mt-6">
                <Button variant="kaspa" size="lg" shimmer onClick={ctaClick(fire.action, fire.outcome, null, live)}>{resolveTokens(ctaLabel, live)}</Button>
              </div>
            ) : null}
          </div>,
        );
      },
    },
    DualPathCTA: {
      label: 'Two-path actions',
      fields: { claimLabel: { type: 'text' }, refundLabel: { type: 'text' } },
      defaultProps: { claimLabel: 'Claim path', refundLabel: 'Return path' },
      render: ({ claimLabel, refundLabel, puck }) => {
        const live = puck?.metadata?.live || {};
        const yes = resolveTokens(claimLabel, live);
        const no = resolveTokens(refundLabel, live);
        const kitTools = Array.isArray(live.opcodeKit?.tools) ? live.opcodeKit.tools : [];
        const a = opcodeSpendClick(kitTools[0]) || { action: 'claim', outcome: 'yes' };
        const bTool = kitTools.find((tool) => tool?.outcome === 'no') || kitTools[1];
        const b = opcodeSpendClick(bTool) || { action: 'refund', outcome: 'no' };
        const ticketSides = /^(yes|no)$/i.test(String(yes).trim()) && /^(yes|no)$/i.test(String(no).trim());
        const closedTicket = ticketDepositClosed(live);
        const open = closedTicket ? false : (ticketSides ? live.buy_actions_enabled === true : live.buy_actions_enabled !== false);
        const statusText = String(live.status || '').trim();
        const fundingChip = /^(active|spent|unverified)$/i.test(statusText);
        const closedNote = closedTicket || (ticketSides && (fundingChip || !statusText))
          ? 'New tickets stay closed. This button does not take a side.'
          : (statusText || 'New tickets are closed.');
        return wrap(
          <div>
            {live.action_note ? (
              <p id="website-action-note" role="status" className="mb-3 text-sm leading-relaxed text-[#f7f8fa]">{String(live.action_note)}</p>
            ) : null}
            <div className="grid grid-cols-2 gap-3">
              <Button variant="glass" size="lg" disabled={!open} className="w-full justify-center text-[#f7f8fa] disabled:cursor-not-allowed disabled:opacity-50" onClick={open ? ctaClick(a.action, a.outcome, null, live) : undefined}>{yes}</Button>
              <Button variant="glass" size="lg" disabled={!open} className="w-full justify-center text-[#f7f8fa] disabled:cursor-not-allowed disabled:opacity-50" onClick={open ? ctaClick(b.action, b.outcome, null, live) : undefined}>{no}</Button>
            </div>
            {open ? null : (
              <p className="mt-3 text-sm leading-relaxed text-[#f7f8fa]">{resolveTokens(closedNote, live)}</p>
            )}
          </div>,
        );
      },
    },
    StickyAction: {
      label: 'Sticky action',
      fields: { label: { type: 'text' }, action: { type: 'select', options: [{ label: 'Open interact', value: 'interact' }, { label: 'Add KAS to this covenant', value: 'deposit' }, { label: 'Redeem or recover', value: 'spend' }, { label: 'Name the witness', value: 'script_witness' }] } },
      defaultProps: { label: 'Continue', action: 'interact' },
      render: ({ label, action, puck }) => {
        const live = puck?.metadata?.live || {};
        return wrap(
          <Button variant="kaspa" className="w-full" onClick={ctaClick(action, action === 'deposit' ? null : 'yes', null, live)}>{resolveTokens(label, live)}</Button>,
        );
      },
    },
    CodePanel: {
      label: 'Redeem hex panel',
      fields: {},
      defaultProps: {},
      render: ({ puck }) => {
        const hex = puck?.metadata?.live?.redeem_script_hex || '';
        return wrap(
          <div className="cvx-panel rounded-2xl p-4">
            <p className="text-[10px] uppercase tracking-widest font-bold cvx-faint">Redeem script</p>
            <pre className="font-mono text-[11px] break-all whitespace-pre-wrap text-white light:text-slate-900 mt-2">{hex || 'Not on record'}</pre>
          </div>,
        );
      },
    },
    NetworkPill: {
      label: 'Network pill',
      fields: {},
      defaultProps: {},
      render: ({ puck }) => {
        const net = puck?.metadata?.live?.network || 'unknown';
        return wrap(<Badge variant="outline">{net}</Badge>);
      },
    },
    SignedPrice: {
      label: 'Live signed price',
      fields: {
        symbol: { type: 'select', label: 'Symbol', options: [{ label: 'BTC-USD', value: 'BTC-USD' }, { label: 'ETH-USD', value: 'ETH-USD' }, { label: 'KAS-USD', value: 'KAS-USD' }] },
        strike: { type: 'text', label: 'Strike (optional)' },
        caption: { type: 'text', label: 'Caption' },
      },
      defaultProps: { symbol: 'BTC-USD', strike: '', caption: 'Signed display quote. Not the settlement attestation.' },
      render: ({ symbol, strike, caption, puck }) => {
        const live = puck?.metadata?.live || {};
        return wrap(
          <SignedPriceView symbol={symbol || 'BTC-USD'} strike={strike} caption={studioDisplaySentence(resolveTokens(caption, live))} />,
        );
      },
    },
    BentoGrid: {
      label: 'Bento grid',
      fields: {
        aTitle: { type: 'text' }, aBody: { type: 'textarea' },
        bTitle: { type: 'text' }, bBody: { type: 'textarea' },
        cTitle: { type: 'text' }, cBody: { type: 'textarea' },
        dTitle: { type: 'text' }, dBody: { type: 'textarea' },
      },
      defaultProps: {
        aTitle: 'The lock', aBody: 'Kaspa consensus checks the redeem script. This page cannot change it.',
        bTitle: 'The page', bBody: 'Every block here is editable in Studio.',
        cTitle: 'The spend', cBody: 'Buttons come from opcodes in the script.',
        dTitle: 'Your DAA', dBody: 'Build another copy on /sandbox with the score you need.',
      },
      render: (props) => {
        const live = props.puck?.metadata?.live || {};
        const cells = [
          [props.aTitle, props.aBody, true],
          [props.bTitle, props.bBody, false],
          [props.cTitle, props.cBody, false],
          [props.dTitle, props.dBody, false],
        ].filter(([t]) => t);
        return wrap(
          <div className="cvx-bento">
            {cells.map(([title, body, wide], i) => (
              <div key={`${title}-${i}`} className={`cvx-panel rounded-2xl p-5 ${wide ? 'cvx-bento-wide' : ''}`}>
                <p className="text-lg font-black text-white light:text-slate-900">{resolveTokens(title, live)}</p>
                {body ? <p className="cvx-body text-sm mt-2 leading-relaxed">{resolveTokens(body, live)}</p> : null}
              </div>
            ))}
          </div>,
        );
      },
    },
    SplitHero: {
      label: 'Split hero',
      fields: {
        title: { type: 'text' },
        subtitle: { type: 'textarea' },
        imageUrl: imageField('Image (upload, optional)'),
        imageSide: { type: 'radio', options: [{ label: 'Image right', value: 'right' }, { label: 'Image left', value: 'left' }] },
        ctaLabel: { type: 'text' },
        ctaAction: { type: 'select', options: [{ label: 'Open interact', value: 'interact' }, { label: 'Redeem or recover', value: 'spend' }, { label: 'Add KAS to this covenant', value: 'deposit' }, { label: 'Name the witness', value: 'script_witness' }] },
      },
      defaultProps: {
        title: '{{name}}',
        subtitle: '{{total_locked}} on Kaspa. The script decides who can spend.',
        imageUrl: '',
        imageSide: 'right',
        ctaLabel: 'Open interact',
        ctaAction: 'interact',
      },
      render: ({ title, subtitle, imageUrl, imageSide, ctaLabel, ctaAction, puck }) => {
        const live = puck?.metadata?.live || {};
        const photo = isUploadedImg(imageUrl);
        const imageFirst = imageSide === 'left';
        return wrap(
          <div className={`cvx-split-hero ${imageFirst ? 'cvx-split-hero--flip' : ''}`}>
            <div className="cvx-split-hero-copy">
              <h1 className="cvx-hero-title text-4xl md:text-5xl font-black leading-[1.05]">{resolveTokens(title, live)}</h1>
              {subtitle ? <p className="cvx-body text-base md:text-lg mt-4 leading-relaxed">{resolveTokens(subtitle, live)}</p> : null}
              {ctaLabel ? (
                <div className="mt-6">
                  <Button variant="kaspa" size="lg" onClick={ctaClick(ctaAction, ctaAction === 'deposit' ? null : 'yes', null, live)}>
                    {resolveTokens(ctaLabel, live)}
                  </Button>
                </div>
              ) : null}
            </div>
            <div className="cvx-split-hero-media">
              {photo ? (
                <img src={imageUrl} alt="" className="h-full w-full object-cover" />
              ) : (
                <div className="cvx-split-hero-fallback" aria-hidden="true" />
              )}
            </div>
          </div>,
        );
      },
    },
    FeatureList: {
      label: 'Feature list',
      fields: {
        items: { type: 'textarea', label: 'Title | body, one per line' },
      },
      defaultProps: { items: 'Read the lock | Compare the address and redeem script with an explorer you trust.\nSign locally | The key never leaves this device.\nPick a DAA | Build a new copy on /sandbox with the score you need.' },
      render: ({ items, puck }) => {
        const live = puck?.metadata?.live || {};
        const rows = textList(items).map((line) => {
          const [t, ...rest] = line.split('|');
          return [t.trim(), rest.join('|').trim()];
        });
        return wrap(
          <ul className="space-y-3">
            {rows.map(([title, body], i) => (
              <li key={`${title}-${i}`} className="cvx-panel rounded-2xl p-4">
                <p className="font-bold text-white light:text-slate-900">{resolveTokens(title, live)}</p>
                {body ? <p className="text-sm cvx-body mt-1 leading-relaxed">{resolveTokens(body, live)}</p> : null}
              </li>
            ))}
          </ul>,
        );
      },
    },
    TeamGrid: {
      label: 'People',
      fields: {
        title: { type: 'text' },
        people: { type: 'textarea', label: 'Name | role | blurb, one per line' },
      },
      defaultProps: {
        title: 'Who this page names',
        people: 'Creator | Indexed deployer | The wallet that published this page.\nVisitor | Your key | You sign in your own wallet.',
      },
      render: ({ title, people, puck }) => {
        const live = puck?.metadata?.live || {};
        const rows = textList(people).map((line) => {
          const [name, role, ...rest] = line.split('|');
          return [name?.trim(), role?.trim(), rest.join('|').trim()];
        });
        return wrap(
          <div>
            {title ? <h2 className="text-xl font-black text-white light:text-slate-900 mb-4">{resolveTokens(title, live)}</h2> : null}
            <div className="grid gap-3 sm:grid-cols-2">
              {rows.map(([name, role, blurb], i) => (
                <div key={`${name}-${i}`} className="cvx-panel rounded-2xl p-4">
                  <p className="font-black text-white light:text-slate-900">{resolveTokens(name, live)}</p>
                  {role ? <p className="text-[11px] uppercase tracking-wider text-[#49eacb] mt-1">{resolveTokens(role, live)}</p> : null}
                  {blurb ? <p className="text-sm cvx-body mt-2 leading-relaxed">{resolveTokens(blurb, live)}</p> : null}
                </div>
              ))}
            </div>
            <p className="text-[11px] cvx-faint mt-3">Names on this card are copy. Signers are only those in the redeem script.</p>
          </div>,
        );
      },
    },
    GradientHeading: {
      label: 'Gradient heading',
      fields: {
        eyebrow: { type: 'text' },
        title: { type: 'text' },
        lead: { type: 'textarea' },
      },
      defaultProps: {
        eyebrow: 'Covenant',
        title: '{{name}}',
        lead: '{{total_locked}} locked. The script is the release rule.',
      },
      render: ({ eyebrow, title, lead, puck }) => {
        const live = puck?.metadata?.live || {};
        return wrap(
          <div className="py-8 text-center">
            {eyebrow ? <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-[#49eacb] mb-3">{resolveTokens(eyebrow, live)}</p> : null}
            <h1 className="cvx-gradient-heading">{resolveTokens(title, live)}</h1>
            {lead ? <p className="cvx-body text-lg mt-4 max-w-2xl mx-auto leading-relaxed">{resolveTokens(lead, live)}</p> : null}
          </div>,
        );
      },
    },
    StatsBand: {
      label: 'Stats band',
      fields: {
        aLabel: { type: 'text' }, aValue: { type: 'text' },
        bLabel: { type: 'text' }, bValue: { type: 'text' },
        cLabel: { type: 'text' }, cValue: { type: 'text' },
        dLabel: { type: 'text' }, dValue: { type: 'text' },
      },
      defaultProps: {
        aLabel: 'Locked', aValue: '{{total_locked}}',
        bLabel: 'Status', bValue: '{{status}}',
        cLabel: 'DAA', cValue: '{{tip_daa}}',
        dLabel: 'Actions', dValue: '{{tx_count}}',
      },
      render: (props) => {
        const live = props.puck?.metadata?.live || {};
        const cells = [
          [props.aLabel, props.aValue], [props.bLabel, props.bValue],
          [props.cLabel, props.cValue], [props.dLabel, props.dValue],
        ].filter(([l, v]) => l && liveShown(v, live));
        return wrap(
          <div className="cvx-stats-band">
            {cells.map(([l, v]) => {
              const shown = liveShown(v, live);
              const status = liveStatusProps(l, shown);
              return (
                <div key={l} className="text-center px-3 py-5">
                  <p className="text-[10px] uppercase tracking-widest cvx-faint">{resolveTokens(l, live)}</p>
                  <p className="text-2xl md:text-3xl font-black text-white light:text-slate-900 mt-1" {...(status || {})}>{shown}</p>
                </div>
              );
            })}
          </div>,
          'cvx-bleed',
        );
      },
    },
    ScreenshotFrame: {
      label: 'Device frame',
      fields: {
        url: imageField('Screenshot (upload)'),
        caption: { type: 'text' },
        frame: { type: 'select', options: [{ label: 'Phone', value: 'phone' }, { label: 'Laptop', value: 'laptop' }] },
      },
      defaultProps: { url: '', caption: '', frame: 'phone' },
      render: ({ url, caption, frame, puck }) => {
        const live = puck?.metadata?.live || {};
        if (!isUploadedImg(url)) {
          return wrap(<p className="text-xs cvx-faint">Upload an image to sit inside the device frame.</p>);
        }
        return wrap(
          <figure className="flex flex-col items-center">
            <div className={frame === 'laptop' ? 'cvx-frame-laptop' : 'cvx-frame-phone'}>
              <img src={url} alt="" className="h-full w-full object-cover" />
            </div>
            {caption ? <figcaption className="text-xs cvx-faint mt-3 text-center">{resolveTokens(caption, live)}</figcaption> : null}
          </figure>,
        );
      },
    },
    Breadcrumb: {
      label: 'Breadcrumb',
      fields: {
        aLabel: { type: 'text' }, aHref: { type: 'text' },
        bLabel: { type: 'text' }, bHref: { type: 'text' },
        current: { type: 'text' },
      },
      defaultProps: {
        aLabel: 'Explore', aHref: siteUrl('/explore'),
        bLabel: 'Build', bHref: siteUrl('/sandbox'),
        current: '{{name}}',
      },
      render: ({ aLabel, aHref, bLabel, bHref, current, puck }) => {
        const live = puck?.metadata?.live || {};
        const crumbs = [[aLabel, aHref], [bLabel, bHref]].filter(([l, h]) => l && isHttpsLink(h));
        return wrap(
          <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-2 text-sm">
            {crumbs.map(([l, h], i) => (
              <span key={h} className="inline-flex items-center gap-2">
                <a href={h.trim()} className="text-[#49eacb] font-semibold" rel="noopener noreferrer" target="_blank">{resolveTokens(l, live)}</a>
                <span className="cvx-faint" aria-hidden="true">/</span>
              </span>
            ))}
            <span className="text-white light:text-slate-900 font-semibold">{resolveTokens(current, live)}</span>
          </nav>,
        );
      },
    },
    MegaFooter: {
      label: 'Mega footer',
      fields: {
        brand: { type: 'text' },
        aTitle: { type: 'text' }, aLinks: { type: 'textarea', label: 'Column A: Label | https://, one per line' },
        bTitle: { type: 'text' }, bLinks: { type: 'textarea', label: 'Column B: Label | https://, one per line' },
        cTitle: { type: 'text' }, cLinks: { type: 'textarea', label: 'Column C: Label | https://, one per line' },
        note: { type: 'text' },
      },
      defaultProps: {
        brand: '{{name}}',
        aTitle: 'This lock',
        aLinks: 'Explore | ' + siteUrl('/explore') + '\nClaim | ' + siteUrl('/sandbox#claim'),
        bTitle: 'Build',
        bLinks: 'Build a covenant | ' + siteUrl('/sandbox') + '\nRecover | ' + siteUrl('/recover'),
        cTitle: 'Learn',
        cLinks: 'What is Kaspa | ' + siteUrl('/kaspa'),
        note: 'The redeem script is the release rule. This footer cannot move funds.',
      },
      render: (props) => {
        const live = props.puck?.metadata?.live || {};
        const col = (title, raw) => {
          const links = textList(raw).map((line) => {
            const [l, ...rest] = line.split('|');
            return [l.trim(), rest.join('|').trim()];
          }).filter(([l, h]) => l && isHttpsLink(h));
          return { title, links };
        };
        const cols = [
          col(props.aTitle, props.aLinks),
          col(props.bTitle, props.bLinks),
          col(props.cTitle, props.cLinks),
        ].filter((c) => c.title || c.links.length);
        return wrap(
          <footer className="cvx-panel rounded-2xl p-6">
            {props.brand ? <p className="font-black text-white light:text-slate-900 mb-5">{resolveTokens(props.brand, live)}</p> : null}
            <div className="grid gap-6 sm:grid-cols-3">
              {cols.map((c) => (
                <div key={c.title}>
                  <p className="text-[11px] font-bold uppercase tracking-wider text-[#49eacb] mb-2">{resolveTokens(c.title, live)}</p>
                  <ul className="space-y-1.5">
                    {c.links.map(([l, h]) => (
                      <li key={h}>
                        <a href={h} className="text-sm cvx-body hover:text-[#49eacb]" rel="noopener noreferrer" target="_blank">{resolveTokens(l, live)}</a>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
            {props.note ? <p className="text-[11px] cvx-faint mt-6">{resolveTokens(props.note, live)}</p> : null}
          </footer>,
        );
      },
    },
    Spotlight: {
      label: 'Spotlight',
      fields: { quote: { type: 'textarea' }, by: { type: 'text' } },
      defaultProps: { quote: 'The script is the release rule. This page is how visitors meet it.', by: '{{name}}' },
      render: ({ quote, by, puck }) => {
        const live = puck?.metadata?.live || {};
        return wrap(
          <div className="cvx-spotlight">
            <p className="text-2xl md:text-3xl font-black leading-snug text-white light:text-slate-900">{resolveTokens(quote, live)}</p>
            {by ? <p className="text-sm text-[#49eacb] mt-4 font-semibold">{resolveTokens(by, live)}</p> : null}
          </div>,
        );
      },
    },
    DaaGuide: {
      label: 'DAA time guide',
      fields: {
        title: { type: 'text' },
        caption: { type: 'textarea' },
      },
      defaultProps: {
        title: 'Time on this lock',
        caption: 'Kaspa does not read a clock. DAA scores are the time the script can see. About ten blocks per second. Build a new copy on /sandbox to pick a different score.',
      },
      render: ({ title, caption, puck }) => {
        const live = puck?.metadata?.live || {};
        const lock = Number(live.timelock);
        const deployed = Number(live.deployed_daa || live.daa_score);
        const observed = Number(live.observed_daa || live.daa_score);
        const hasLock = Number.isFinite(lock) && lock > 0;
        const hasNow = Number.isFinite(observed) && observed > 0;
        const wait = hasLock && hasNow ? secondsBetweenDaa(observed, lock) : null;
        const remaining = wait != null && wait > 0 ? formatDuration(wait) : null;
        const reached = hasLock && hasNow && observed >= lock;
        return wrap(
          <div className="cvx-panel rounded-2xl p-5" data-daa-guide="1">
            {title ? <p className="text-[10px] uppercase tracking-widest font-bold text-[#49eacb] mb-2">{resolveTokens(title, live)}</p> : null}
            <dl className="grid gap-3 sm:grid-cols-3">
              <div>
                <dt className="text-[11px] cvx-faint">Lock DAA</dt>
                <dd className="font-mono text-sm text-white light:text-slate-900 mt-1">{hasLock ? lock.toLocaleString() : 'Not in this script'}</dd>
              </div>
              <div>
                <dt className="text-[11px] cvx-faint">Deploy DAA</dt>
                <dd className="font-mono text-sm text-white light:text-slate-900 mt-1">{Number.isFinite(deployed) && deployed > 0 ? deployed.toLocaleString() : EMPTY_MARK}</dd>
              </div>
              <div>
                <dt className="text-[11px] cvx-faint">Wait</dt>
                <dd className="text-sm font-semibold text-white light:text-slate-900 mt-1">
                  {reached ? 'The lock DAA is behind the tip used on this page.' : (remaining || 'Set a DAA on Build')}
                </dd>
              </div>
            </dl>
            {caption ? <p className="text-[12px] cvx-body mt-4 leading-relaxed">{resolveTokens(caption, live)}</p> : null}
          </div>,
        );
      },
    },
    TicketBoard: {
      label: 'Ticket board (live)',
      fields: {
        title: { type: 'text' },
        emptyText: { type: 'textarea', label: 'Copy before the board is live' },
        ctaLabel: { type: 'text', label: 'Open-seat button' },
      },
      defaultProps: {
        title: 'The hall',
        emptyText: 'The board fills as tickets lock. Connect Covex Wallet to see seats you already hold.',
        ctaLabel: 'Buy',
      },
      render: ({ title, emptyText, ctaLabel, puck }) => {
        const live = puck?.metadata?.live || {};
        const raffle = live.raffle && typeof live.raffle === 'object' ? live.raffle : null;
        let seats = Array.isArray(raffle?.seats) ? raffle.seats : [];
        const kind = String(live.profile?.kind || live.redeem_kind || '');
        if (!seats.length) {
          const n = kind.includes('raffle_lucky') ? 50 : (kind.includes('raffle_ten') ? 10 : 0);
          if (n) seats = Array.from({ length: n }, (_, i) => ({ index: i, sold: false, yours: false, preview: '' }));
        }
        const yours = Array.isArray(raffle?.yours) ? raffle.yours : seats.filter((s) => s?.yours).map((s) => Number(s.index) + 1);
        const filled = Number(raffle?.filled) || seats.filter((seat) => seat?.sold).length;
        const tickets = Number(raffle?.tickets) || seats.length;
        const open = Number.isFinite(Number(raffle?.open)) ? Number(raffle.open) : Math.max(0, tickets - filled);
        const pct = tickets ? Math.max(0, Math.min(100, (filled / tickets) * 100)) : 0;
        const yoursLine = yours.length === 1
          ? `You hold seat ${String(yours[0]).padStart(2, '0')}.`
          : (yours.length > 1 ? `You hold seats ${yours.map((n) => String(n).padStart(2, '0')).join(', ')}.` : '');
        const lastTaken = filled > 0 ? String(filled).padStart(2, '0') : '';
        const ticketKas = raffle?.ticketKas || (kind.includes('raffle_lucky') ? 1 : (kind.includes('raffle_ten') ? 10 : 0));
        const locked = raffle?.lockedKas != null ? raffle.lockedKas : live.amount_kaspa;
        return wrap(
          <div
            className="cvx-ticket-hall"
            data-ticket-board="1"
            data-live-board="1"
            data-ticket-filled={String(filled)}
            data-ticket-count={String(tickets)}
            data-ticket-yours={yours.join(',')}
          >
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <p className="text-[11px] uppercase tracking-[0.16em] font-semibold text-[#49eacb]">{resolveTokens(title, live)}</p>
                <p className="mt-1 text-[26px] sm:text-[32px] font-semibold tracking-tight text-[#f7f8fa] light:text-slate-900">
                  {tickets ? `${filled} of ${tickets} taken` : resolveTokens(emptyText, live)}
                </p>
                <p className="mt-1 text-sm cvx-body">
                  {open ? `${open} open` : 'Every seat is taken'}
                  {ticketKas ? `, ${ticketKas} KAS a seat` : ''}
                  {locked != null && locked !== '' ? `, ${locked} KAS locked` : ''}
                </p>
              </div>
              {lastTaken ? (
                <p className="text-sm font-semibold text-[#49eacb]">Last taken, seat {lastTaken}</p>
              ) : null}
            </div>
            {tickets ? (
              <div className="cvx-ticket-meter" aria-hidden="true">
                <span style={{ width: `${pct}%` }} />
              </div>
            ) : null}
            {yoursLine ? (
              <div className="cvx-ticket-yours-banner" data-ticket-yours-banner="1">{yoursLine} This is your ticket on this lock.</div>
            ) : (
              <p className="text-[12px] cvx-muted">Connect Covex Wallet to highlight seats you already hold.</p>
            )}
            <div className="cvx-ticket-legend">
              <span><i className="cvx-ticket-swatch is-open" /> Open</span>
              <span><i className="cvx-ticket-swatch is-sold" /> Taken</span>
              <span><i className="cvx-ticket-swatch is-yours" /> Yours</span>
            </div>
            {seats.length === 0 ? (
              <p className="text-sm cvx-body leading-relaxed">{resolveTokens(emptyText, live)}</p>
            ) : (
              <div className="cvx-ticket-grid">
                {seats.map((seat) => {
                  const n = Number(seat.index) + 1;
                  const sold = Boolean(seat.sold);
                  const yoursSeat = Boolean(seat.yours);
                  const label = yoursSeat ? 'Yours' : (sold ? (seat.preview || 'Taken') : resolveTokens(ctaLabel, live));
                  return (
                    <button
                      key={seat.index}
                      type="button"
                      data-ticket-seat={n}
                      data-ticket-state={yoursSeat ? 'yours' : (sold ? 'sold' : 'open')}
                      className={`cvx-ticket-seat${sold ? ' is-sold' : ' is-open'}${yoursSeat ? ' is-yours' : ''}`}
                      disabled={sold}
                      onClick={sold ? undefined : ctaClick('interact', 'yes', '', live)}
                    >
                      <span className="cvx-ticket-num">{String(n).padStart(2, '0')}</span>
                      <span className="cvx-ticket-label">{label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>,
        );
      },
    },
    SwitchBoard: {
      label: 'Switch board (live)',
      fields: {
        title: { type: 'text' },
        helper: { type: 'textarea' },
      },
      defaultProps: {
        title: 'The switch',
        helper: 'You choose the amount, the wait, and the heir. Your wallet signs. The script pays the locked amount in full.',
      },
      render: ({ title, helper, puck }) => {
        const live = puck?.metadata?.live || {};
        return wrap(
          <SwitchBoardView
            title={title}
            helper={helper}
            live={live}
            resolveTokens={resolveTokens}
            ctaClick={ctaClick}
            Button={Button}
          />,
        );
      },
    },
    OutcomeBoard: {
      label: 'Outcome board (live)',
      fields: {
        title: { type: 'text' },
        yesLabel: { type: 'text' },
        noLabel: { type: 'text' },
        refundLabel: { type: 'text' },
      },
      defaultProps: {
        title: 'Choose a path',
        yesLabel: 'YES',
        noLabel: 'NO',
        refundLabel: 'Return',
      },
      render: ({ title, yesLabel, noLabel, refundLabel, puck }) => {
        const live = puck?.metadata?.live || {};
        return wrap(
          <div className="cvx-outcome-board" data-outcome-board="1" data-live-board="1">
            <p className="text-[11px] uppercase tracking-[0.16em] font-semibold text-[#49eacb]">{resolveTokens(title, live)}</p>
            <p className="mt-1 text-[22px] font-semibold tracking-tight text-[#f7f8fa] light:text-slate-900">{resolveTokens('{{total_locked}}', live)}</p>
            <p className="mt-1 text-sm cvx-body">YES, NO, or refund. One coin. The matching secret plus that side's key spends it.</p>
            <div className="mt-4 grid gap-2 sm:grid-cols-3">
              <Button variant="kaspa" className="w-full" onClick={ctaClick('outcome', 'yes', '', live)}>{resolveTokens(yesLabel, live)}</Button>
              <Button variant="glass" className="w-full" onClick={ctaClick('outcome', 'no', '', live)}>{resolveTokens(noLabel, live)}</Button>
              <Button variant="glass" className="w-full" onClick={ctaClick('refund', 'no', '', live)}>{resolveTokens(refundLabel, live)}</Button>
            </div>
          </div>,
        );
      },
    },
    ChessBoard: {
      label: 'Clocked board (live)',
      fields: {
        title: { type: 'text' },
        helper: { type: 'textarea' },
      },
      defaultProps: {
        title: 'The board',
        helper: 'FIDE rules. Legal-move dots. Each ply hops the lock. Your wallet signs on the same click.',
      },
      render: (props) => wrap(<ChessBoardLive {...props} />, 'cvx-bleed cvx-chess-pad'),
    },
    ChessLobby: {
      label: 'Table lobby (live)',
      fields: {
        title: { type: 'text' },
      },
      defaultProps: {
        title: 'Open a table',
        openHall: 'no',
      },
      render: (props) => wrap(<ChessLobbyLive {...props} />),
    },
    ChessClaim: {
      label: 'Winner claim (live)',
      fields: {
        title: { type: 'text' },
      },
      defaultProps: {
        title: 'Claim the lock',
      },
      render: (props) => wrap(<ChessClaimLive {...props} />),
    },
    PoolLocks: {
      label: 'Locks on this page',
      fields: {
        title: { type: 'text' },
      },
      defaultProps: {
        title: 'Locks on this page',
      },
      render: (props) => wrap(<PoolLocksLive {...props} />),
    },
    TicTacToeBoard: {
      label: 'Grid board (live)',
      fields: {
        title: { type: 'text' },
        helper: { type: 'textarea' },
      },
      defaultProps: {
        title: 'The grid',
        helper: 'Three in a row. Each mark hops the lock. The waiting side receives 98 percent. Two percent stays in the house.',
      },
      render: (props) => wrap(<TttBoardLive {...props} />),
    },
    TicTacToeLobby: {
      label: 'Grid lobby (live)',
      fields: { title: { type: 'text' } },
      defaultProps: { title: 'Open a table' },
      render: (props) => wrap(<TttLobbyLive {...props} />),
    },
    TicTacToeClaim: {
      label: 'Grid claim (live)',
      fields: { title: { type: 'text' } },
      defaultProps: { title: 'Claim the lock' },
      render: (props) => wrap(<TttClaimLive {...props} />),
    },
    NamesBoard: {
      label: 'Inscribe .k (live)',
      fields: {
        title: { type: 'text' },
        helper: { type: 'textarea' },
        ctaLabel: { type: 'text', label: 'Inscribe button' },
        featured: { type: 'text', label: 'Featured names' },
      },
      defaultProps: {
        title: 'Inscribe .k domain',
        helper: 'Look up a name. Inscribe only if it is free. The live registry receives the posted tier. This page creator receives 1 extra KAS.',
        ctaLabel: 'Inscribe',
        featured: 'kaspa, bitcoin, k, kas, wallet, name, ai, btc',
      },
      render: ({ title, helper, ctaLabel, featured, puck }) => {
        const live = puck?.metadata?.live || {};
        return wrap(
          <NamesBoard
            live={live}
            title={title}
            helper={helper}
            ctaLabel={ctaLabel}
            featured={featured}
            resolveTokens={resolveTokens}
          />,
          'nb-host',
        );
      },
    },
    TypeBlock: {
      label: 'Type block',
      fields: {
        text: { type: 'textarea' },
        role: { type: 'select', options: [
          { label: 'Display', value: 'display' },
          { label: 'Title', value: 'title' },
          { label: 'Lead', value: 'lead' },
          { label: 'Body', value: 'body' },
        ] },
        align: { type: 'radio', options: [{ label: 'Left', value: 'left' }, { label: 'Center', value: 'center' }] },
      },
      defaultProps: { text: '{{name}}', role: 'title', align: 'left' },
      render: ({ text, role, align, puck }) => {
        const live = puck?.metadata?.live || {};
        const center = align === 'center';
        const cls = role === 'display'
          ? 'text-[40px] sm:text-[56px] font-semibold tracking-tight leading-[1.1] cvx-title'
          : role === 'lead'
            ? 'text-[18px] sm:text-[20px] leading-relaxed cvx-body'
            : role === 'body'
              ? 'text-[15px] leading-relaxed cvx-body'
              : 'text-[28px] sm:text-[36px] font-semibold tracking-tight cvx-title';
        return wrap(
          <p className={`${cls}${center ? ' text-center' : ''}`}>{resolveTokens(text, live)}</p>,
        );
      },
    },
    ButtonRow: {
      label: 'Button row',
      fields: {
        aLabel: { type: 'text' }, aAction: { type: 'select', options: [{ label: 'Interact', value: 'interact' }, { label: 'Add KAS', value: 'deposit' }, { label: 'Spend', value: 'spend' }] },
        bLabel: { type: 'text' }, bAction: { type: 'select', options: [{ label: 'Interact', value: 'interact' }, { label: 'Add KAS', value: 'deposit' }, { label: 'Spend', value: 'spend' }] },
        cLabel: { type: 'text' }, cAction: { type: 'select', options: [{ label: 'Interact', value: 'interact' }, { label: 'Add KAS', value: 'deposit' }, { label: 'Spend', value: 'spend' }] },
      },
      defaultProps: { aLabel: 'Open', aAction: 'interact', bLabel: '', bAction: 'interact', cLabel: '', cAction: 'interact' },
      render: ({ aLabel, aAction, bLabel, bAction, cLabel, cAction, puck }) => {
        const live = puck?.metadata?.live || {};
        const row = [[aLabel, aAction], [bLabel, bAction], [cLabel, cAction]].filter(([l]) => String(l || '').trim());
        return wrap(
          <div className="flex flex-wrap gap-2">
            {row.map(([label, action], i) => (
              <Button key={`${action}-${i}`} variant={i === 0 ? 'kaspa' : 'glass'} onClick={ctaClick(action, action === 'deposit' ? null : 'yes', '', live)}>
                {resolveTokens(label, live)}
              </Button>
            ))}
          </div>,
        );
      },
    },
    SectionBand: {
      label: 'Section band',
      fields: {
        eyebrow: { type: 'text' },
        title: { type: 'text' },
        lead: { type: 'textarea' },
        tone: { type: 'select', options: [{ label: 'Kaspa', value: 'kaspa' }, { label: 'Gold', value: 'gold' }, { label: 'Ink', value: 'ink' }] },
      },
      defaultProps: { eyebrow: 'Section', title: '{{name}}', lead: '', tone: 'kaspa' },
      render: ({ eyebrow, title, lead, tone, puck }) => {
        const live = puck?.metadata?.live || {};
        const toneCls = tone === 'gold' ? 'text-[#e8af34]' : tone === 'ink' ? 'cvx-muted' : 'text-[#49eacb]';
        return wrap(
          <div className="cvx-section-band">
            {eyebrow ? <p className={`text-[11px] uppercase tracking-[0.16em] font-semibold ${toneCls}`}>{resolveTokens(eyebrow, live)}</p> : null}
            <h2 className="mt-1 text-[28px] sm:text-[36px] font-semibold tracking-tight cvx-title">{resolveTokens(title, live)}</h2>
            {lead ? <p className="mt-2 text-sm cvx-body leading-relaxed max-w-2xl">{resolveTokens(lead, live)}</p> : null}
          </div>,
        );
      },
    },
    CoverStage: {
      label: 'Cover stage',
      fields: {
        kicker: { type: 'text' },
        title: { type: 'text' },
        subtitle: { type: 'textarea' },
        imageUrl: imageField('Cover photo (upload or same-origin)'),
        ctaLabel: { type: 'text', label: 'Button label (blank to hide)' },
        ctaAction: { type: 'select', options: [{ label: 'Open interact', value: 'interact' }, { label: 'Add KAS to this covenant', value: 'deposit' }, { label: 'Redeem or recover', value: 'spend' }, { label: 'Name the witness', value: 'script_witness' }] },
        aLabel: { type: 'text' }, aValue: { type: 'text' },
        bLabel: { type: 'text' }, bValue: { type: 'text' },
        cLabel: { type: 'text' }, cValue: { type: 'text' },
      },
      defaultProps: {
        kicker: 'On Kaspa',
        title: '{{name}}',
        subtitle: '{{total_locked}} locked. The script decides who can spend.',
        imageUrl: '',
        ctaLabel: 'Open',
        ctaAction: 'interact',
        aLabel: 'Locked', aValue: '{{total_locked}}',
        bLabel: 'Status', bValue: '{{status}}',
        cLabel: 'DAA', cValue: '{{tip_daa}}',
      },
      render: ({ kicker, title, subtitle, imageUrl, ctaLabel, ctaAction, aLabel, aValue, bLabel, bValue, cLabel, cValue, puck }) => {
        const live = puck?.metadata?.live || {};
        const photo = isUploadedImg(imageUrl) ? imageUrl : '';
        const chips = [[aLabel, aValue], [bLabel, bValue], [cLabel, cValue]]
          .map(([l, v]) => [l, liveShown(v, live)])
          .filter(([l, v]) => l && v && String(l).toLowerCase() !== 'network');
        return wrap(
          <section className="cvx-cover-stage" data-studio-block="cover-stage">
            {photo ? <img src={photo} alt="" className="cvx-cover-stage-photo" /> : <div className="cvx-cover-stage-photo cvx-cover-stage-fallback" aria-hidden="true" />}
            <div className="cvx-cover-stage-veil" aria-hidden="true" />

            <div className="cvx-cover-stage-copy">
              {kicker ? <p className="cvx-cover-stage-kicker">{resolveTokens(kicker, live)}</p> : null}
              <h1 className="cvx-cover-stage-title">{resolveTokens(title, live)}</h1>
              {subtitle ? <p className="cvx-cover-stage-lead">{resolveTokens(subtitle, live)}</p> : null}
              {chips.length ? (
                <div className="cvx-cover-stage-chips">
                  {chips.map(([label, shown]) => {
                    const status = liveStatusProps(label, shown);
                    return (
                      <span key={label}>
                        <small>{resolveTokens(label, live)}</small>
                        <strong {...(status || {})}>{shown}</strong>
                      </span>
                    );
                  })}
                </div>
              ) : null}
              {ctaLabel ? (() => {
                const fire = resolveLiveCta(ctaAction, ctaAction === 'deposit' ? null : 'yes', live);
                return (
                  <div className="mt-5">
                    <Button variant="kaspa" size="lg" shimmer onClick={ctaClick(fire.action, fire.outcome, null, live)}>
                      {resolveTokens(ctaLabel, live)}
                    </Button>
                  </div>
                );
              })() : null}
            </div>
          </section>,
          'cvx-bleed',
        );
      },
    },
    ProofBar: {
      label: 'Proof bar',
      fields: {
        caption: { type: 'text' },
      },
      defaultProps: { caption: 'P2SH on Kaspa. Compare this address with an explorer you trust.' },
      render: (props) => wrap(<ProofBarView caption={props.caption} puck={props.puck} />),
    },
    ShineCTA: {
      label: 'Shine action',
      fields: {
        label: { type: 'text', label: 'Button label (blank uses the opcode tool)' },
        helper: { type: 'textarea' },
        opcode: { type: 'text', label: 'Opcode this button names' },
        spendPath: { type: 'text', label: 'Spend this button runs, when the opcode is on several spends' },
        honest: { type: 'select', label: 'What the click does', options: [
          { label: 'Spend when this opcode wires one', value: 'auto' },
          { label: 'Show the opcode. Do not spend', value: 'show' },
        ] },
        action: { type: 'select', label: 'On click when no opcode tool exists', options: [
          { label: 'Open interact panel', value: 'interact' },
          { label: 'Add KAS to this covenant', value: 'deposit' },
          { label: 'Redeem or recover', value: 'spend' },
          { label: 'Name the witness', value: 'script_witness' },
        ] },
        outcome: { type: 'radio', label: 'Outcome', options: [{ label: 'YES', value: 'yes' }, { label: 'NO', value: 'no' }] },
        amount: { type: 'text', label: 'Suggested amount (KAS)' },
      },
      defaultProps: {
        label: '',
        opcode: '',
        honest: 'auto',
        helper: 'Your wallet opens on this click. Kaspa, not this page, moves the coins.',
        action: 'spend',
        outcome: 'yes',
        amount: '',
      },
      render: ({ label, opcode, honest, helper, action, outcome, amount, spendPath, puck }) => {
        const live = puck?.metadata?.live || {};
        const tools = Array.isArray(live.opcodeKit?.tools) ? live.opcodeKit.tools : [];
        const named = String(opcode || '').trim();
        let matched = named ? opcodeChipControl({ name: named, push: false, wiresButton: true }, tools) : null;
        const paths = named && SPEND_OPCODES.includes(named) ? opcodeChipPaths({ name: named, push: false }, tools).filter((t) => t.action !== 'script_witness') : [];
        if (named && !matched && paths.length > 1 && spendPath) {
          const hit = paths.find((t) => (t.id || t.action) === spendPath);
          if (hit) matched = opcodeSpendClick(hit);
        }
        if (named && (!matched || honest === 'show' || honest === 'label')) {
          return wrap(
            <p className="cvx-opcode-label" data-studio-block="opcode-label" data-opcode-place="label">
              <code className="cvx-opcode-chip" data-opcode-chip="label">{named}</code>
              <span className="cvx-body text-[13px]">{paths.length > 1 ? ' This opcode is on several spends. Pick which spend its button runs in Studio.' : ' On this covenant. This label does not move the coin.'}</span>
            </p>,
          );
        }
        const tool = honest === 'show'
          ? null
          : matched
            ? (tools.find((row) => row.id === matched.toolId) || null)
            : (named ? null : (tools[0] || null));
        const closed = pageSpendClosedReason(tool?.id);
        const intent = !closed && tool ? (matched || opcodeSpendClick(tool)) : null;
        const shown = resolveTokens(label, live) || (named || tool?.label || 'Review in your wallet');
        const ops = named ? [named] : opcodeNamesForTool(tool);
        const showOnly = honest === 'show' || (named && !matched);
        const fireAction = showOnly ? '' : (intent?.action || (!closed ? action : ''));
        const fireOutcome = intent?.outcome ?? outcome;
        return wrap(
          <div className="cvx-shine-cta" data-studio-block="shine-cta" data-opcode-tool={tool?.id || ''}>
            <div className="cvx-shine-cta-beam" aria-hidden="true" />
            {showOnly ? (
              <button
                type="button"
                data-opcode-place="show"
                data-opcode-chip="button"
                className="relative z-[1] inline-flex min-h-11 items-center rounded-full border border-white/20 px-4 text-[15px] font-semibold cvx-title"
              >
                {shown}
              </button>
            ) : closed || !fireAction ? (
              <p className="relative z-[1] text-[15px] font-semibold cvx-title">{shown}</p>
            ) : (
              <Button
                variant="kaspa"
                size="xl"
                shimmer
                className="relative z-[1] w-full sm:w-auto"
                data-opcode-action={fireAction || ''}
                onClick={ctaClick(fireAction, fireOutcome, amount, live)}
              >
                {shown}
              </Button>
            )}
            {ops.length ? (
              <div className="cvx-opcode-chips relative z-[1] mt-3">
                {ops.map((name) => (
                  <span key={name} data-opcode-chip="label" className="cvx-opcode-chip">{name}</span>
                ))}
              </div>
            ) : null}
            <p className="relative z-[1] mt-2 text-[13px] leading-relaxed cvx-body">{closed || resolveTokens(helper, live)}</p>
          </div>,
        );
      },
    },
    BeamCard: {
      label: 'Beam card',
      fields: {
        kicker: { type: 'text' },
        title: { type: 'text' },
        body: { type: 'textarea' },
      },
      defaultProps: {
        kicker: 'On Kaspa',
        title: '{{name}}',
        body: 'Kaspa holds the coins. This page cannot move them by itself.',
      },
      render: ({ kicker, title, body, puck }) => {
        const live = puck?.metadata?.live || {};
        return wrap(
          <div className="cvx-beam-card" data-studio-block="beam-card">
            {kicker ? <p className="text-[11px] uppercase tracking-[0.16em] font-semibold text-[#49eacb]">{resolveTokens(kicker, live)}</p> : null}
            <p className="mt-1 text-[22px] font-semibold tracking-tight cvx-title">{resolveTokens(title, live)}</p>
            {body ? <p className="mt-2 text-sm cvx-body leading-relaxed">{resolveTokens(body, live)}</p> : null}
          </div>,
        );
      },
    },

  };
}
