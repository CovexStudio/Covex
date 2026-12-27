/**
 * Puck component catalog for covenant pages. Creators compose pages ONLY from
 * these platform-authored blocks: props are plain JSON, no user HTML or JS ever
 * reaches the DOM (the single sanctioned HTML surface is the RichText block, which
 * runs a strict markdown allowlist sanitizer), so published pages are phishing/XSS
 * safe by design. The mandatory transparency panel lives outside Puck and cannot
 * be removed.
 *
 * THEME: every structural surface (panel, border, muted text, divider, CTA tint)
 * is a `.cvx-*` class from styles/covexPuck.css with a matching `.light` override,
 * so blocks render premium in BOTH dark and light without per-render theme logic.
 * CTAs route through ui/Button (which is already light-aware); card-shaped blocks
 * route through ui/Card. Creator-chosen accent HEX stays inline (they picked it).
 *
 * LIVE DATA: blocks read the live, server-derived covenant state passed to
 * <Puck>/<Render metadata={{ live }}>. Any text field may embed tokens like
 * {{amount_kaspa}}, {{status}}, {{tx_count}}, {{network}}, {{fee_pct}},
 * {{pool_total}}, {{pool_yes}}, {{pool_no}}, {{odds_yes}}, {{odds_no}},
 * {{total_locked}}, {{kickoff}}, {{settle_at}}, {{timelock}}, {{oracle_pubkey}}.
 * Structured blocks also read live.actions / live.pool / live.odds off metadata.
 * Tokens are resolved at render time only; creators can never inject HTML/JS and
 * never set a fund destination here (that is always derived server-side).
 *
 * HONESTY: the EnforcementBadge reflects the SERVER-derived enforcement_reality as
 * a static label only (never a fund flow). No block may make an enforcement claim
 * the record does not support.
 *
 * IMAGES: image fields accept https:// (or data:image/) URLs only; anything else
 * renders a neutral placeholder. The look (gradients, glass) is built from
 * platform design tokens so a page reads premium even with no uploaded image.
 */
import Button from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import Badge from '@/components/ui/Badge';
import { Check, Quote, X, MessageCircle, Send, GitBranch, Globe, Trophy } from './routeIcons.js';
import { renderSafeMarkdown } from './safeMarkdown';
import { colorField, iconField, imageField } from './puckFieldFactories.jsx';
import { SAFE_COLOR } from './safeColor';
import { badgeTextFor, badgeVariantFor } from './enforcement-palette.js';
import { activityAmount, historyCount, historyNotice } from './covenantActivityHistory.js';
import { resolveTokens, BoundText, toNum, isUploadedImg, placeholder } from './puckShared';
import { absoluteLockTimeNote, refundPathAgeNote } from './liveTrackers.js';
import { isRecoveryAction } from './recoveryIntent.js';
import { opcodeSpendClick, resolveLiveCta } from './opcodeSpend.js';
import { opcodeBoardItems } from './studioLogic.js';
import StudioLogicStage from '../components/StudioLogicStage.jsx';
import { pageSpendClosedReason } from './pageSpend.js';
import { IconOrEmoji, CarouselBlock, TabsBlock, AccordionBlock, CounterBlock, CountdownBlock, VideoFacade } from './puckBlocks.jsx';
import { extraStudioComponents } from './puckCatalogExtra.jsx';
import { publishCovenantAction } from './studioAction.js';
import { siteFaceFromLive } from './exploreCardFace.js';
import { liveStatusProps } from './liveStatus.js';
import { CHESSCOM_DARK, CHESSCOM_FRAME, CHESSCOM_LIGHT, chessComPieceSrc } from './chessComPieces.js';
import { STUDIO_FACES, STUDIO_TOOL_IDS, STUDIO_TOKEN_DEFAULTS, STUDIO_TOKEN_FIELDS, studioTokenStyle, studioToolComponents } from './studioTools.jsx';
import './../styles/covexPuck.css';

// SAFE_COLOR now lives in lib/safeColor.js (import it from there); the shared
// render helpers live in lib/puckShared.jsx and the hoisted stateful block
// bodies in lib/puckBlocks.jsx, so this module exports no components
// (react-refresh/only-export-components).

const align = (a) => (a === 'center' ? 'text-center mx-auto' : a === 'right' ? 'text-right ml-auto' : 'text-left');

// Only an absolute https link is ever emitted as an href (no javascript:/data:/relative).
const isHttpsLink = (u) => typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(u.trim());

// Video embeds: a STRICT two-provider allowlist (YouTube, Vimeo). The creator never
// supplies a raw src or iframe markup; we extract the video id and BUILD the embed URL
// ourselves from a fixed template, so a hostile string can never become an arbitrary
// frame. Anything that is not a recognised YouTube/Vimeo URL returns null (no embed).
export const parseVideoEmbed = (raw) => {
  const v = String(raw || '').trim();
  if (!v) return null;
  // YouTube: watch?v=ID | youtu.be/ID | /embed/ID (ID is exactly 11 url-safe chars)
  let m = v.match(/^https:\/\/(?:www\.)?(?:youtube\.com\/(?:watch\?v=|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})(?:[?&#].*)?$/i);
  if (m) return { src: `https://www.youtube-nocookie.com/embed/${m[1]}`, title: 'YouTube video' };
  // Vimeo: vimeo.com/ID | player.vimeo.com/video/ID (ID is digits)
  m = v.match(/^https:\/\/(?:www\.)?(?:vimeo\.com\/|player\.vimeo\.com\/video\/)(\d{6,12})(?:[?&#].*)?$/i);
  if (m) return { src: `https://player.vimeo.com/video/${m[1]}`, title: 'Vimeo video' };
  return null;
};

// IconOrEmoji (stored lucide icon name -> component, emoji fallback) moved to
// lib/puckBlocks.jsx with the other hoisted block bodies; imported above.

// A creator-placed CTA NEVER carries a destination. It posts a typed intent the
// covenant page validates and routes; the real address + scriptHash are always
// derived server-side from the indexed covenant record. (See CovenantInteractive.)
export function studioActionAllowed(live) {
  if (live && Object.prototype.hasOwnProperty.call(live, 'buy_actions_enabled')) {
    return live.buy_actions_enabled === true;
  }
  return true;
}

const ctaClick = (action, outcome, amount, live) => (e) => {
  e.preventDefault();
  const fire = resolveLiveCta(action, outcome, live);
  const posted = fire.action || 'interact';
  // Ticket buying stays closed with the event flag. A spend the script already
  // records still opens, including on a hosted page whose tickets are closed.
  if (!studioActionAllowed(live) && !isRecoveryAction(posted) && posted !== 'script_witness') return;
  publishCovenantAction({
    type: 'COVENANT_ACTION',
    action: posted,
    outcome: fire.outcome ?? null,
    amountKas: amount != null ? (toNum(amount, live) || null) : null,
  });
};


// CTA banner surface class per gradient choice (light handled in covexPuck.css).
const CTA_CLASS = { kaspa: 'cvx-cta-kaspa', gold: 'cvx-cta-gold', purple: 'cvx-cta-purple', blue: 'cvx-cta-blue' };
// ui/Button variant per CTA gradient so the button matches the banner mood.
const CTA_BTN_VARIANT = { kaspa: 'kaspa', gold: 'gold', purple: 'kaspa', blue: 'kaspa' };

// Stat highlight accent: a theme-flipping class for the two brand hues, else inline.
const HL_CLASS = { 'kaspa-green': 'cvx-accent-teal', 'kaspa-gold': 'cvx-accent-gold' };
const HL_INLINE = { purple: '#A855F7', blue: '#3B82F6' };

// Map a column count to literal Tailwind classes (kept as literals so JIT keeps them).
const COL_CLASS = { '2': 'sm:grid-cols-2', '3': 'sm:grid-cols-2 lg:grid-cols-3', '4': 'sm:grid-cols-2 lg:grid-cols-4' };

// Available live tokens, surfaced to creators in the Studio helper panel.
export const LIVE_TOKENS = [
  { token: 'name', desc: 'Covenant name' },
  { token: 'status', desc: 'Canonical event or covenant status from live verified data' },
  { token: 'network', desc: 'Kaspa network' },
  { token: 'amount_kaspa', desc: 'Current verified KAS or Unavailable' },
  { token: 'total_locked', desc: 'KAS locked, formatted' },
  { token: 'tx_count', desc: 'On-chain actions seen' },
  { token: 'fee_pct', desc: 'Creator fee percent' },
  { token: 'rebate_pct', desc: 'Loser rebate percent' },
  { token: 'pool_total', desc: 'Total KAS deposited in the pool' },
  { token: 'pool_yes', desc: 'YES pool size (markets)' },
  { token: 'pool_no', desc: 'NO pool size (markets)' },
  { token: 'odds_yes', desc: 'YES payout x, implied from deposits' },
  { token: 'odds_no', desc: 'NO payout x, implied from deposits' },
  { token: 'kickoff', desc: 'Event kickoff time (markets)' },
  { token: 'settle_at', desc: 'Settlement / resolve time' },
  { token: 'timelock', desc: 'Absolute timelock DAA (timelock covenants)' },
  { token: 'oracle_pubkey', desc: 'external resolver x-only key' },
  { token: 'creator', desc: 'Creator address, short' },
  { token: 'raffle_filled', desc: 'Sold seats on a ticket board' },
  { token: 'raffle_tickets', desc: 'Seat count on a ticket board' },
  { token: 'raffle_open', desc: 'Open seats still for sale' },
  { token: 'raffle_yours', desc: 'Seat numbers this connected wallet holds' },
  { token: 'lock_daa', desc: 'Heir or lock DAA written into the redeem' },
  { token: 'tip_daa', desc: 'Live Kaspa DAA tip' },
  { token: 'blocks_remaining', desc: 'DAA remaining until this lock opens' },
  { token: 'p2sh_address', desc: 'This lock address' },
  { token: 'event_lifecycle', desc: 'Canonical event lifecycle, or unavailable' },
  { token: 'publication_section', desc: 'Where this event belongs in public discovery' },
  { token: 'deadline_daa', desc: 'Resolution deadline DAA, or unavailable' },
  { token: 'observed_daa', desc: 'Observed mainnet DAA used for the deadline check' },
];

// Saved pages from before the tokens. Fixed lists only; a stored string never reaches CSS.
const LEGACY_SHADOW = {
  flat: 'none',
  soft: '0 18px 55px rgba(0,0,0,0.24), inset 0 1px 0 rgba(255,255,255,0.05)',
  deep: '0 28px 80px rgba(0,0,0,0.42), inset 0 1px 0 rgba(255,255,255,0.06)',
};
const LEGACY_FONT = {
  inter: "'Inter', system-ui, -apple-system, sans-serif",
  display: "'Chakra Petch', 'Inter', system-ui, sans-serif",
  mono: "'JetBrains Mono', ui-monospace, monospace",
};

const skeletonRows = (n, h = 'h-10') => (
  <div className="space-y-2">{Array.from({ length: n }).map((_, i) => <div key={i} className={`skeleton ${h} w-full`} />)}</div>
);

export const puckConfig = {
  // Root tokens: color, type scale, space, radius, and max width. Every tool block reads them
  // through --tok-* custom properties, and the older blocks read the matching --cvx-* names, so
  // changing a token changes the page. There are no named looks or background presets.
  root: {
    fields: {
      ...STUDIO_TOKEN_FIELDS,
      pageLogo: imageField('Logo (upload, optional)'),
      backgroundImage: imageField('Background image (upload from your device)'),
    },
    defaultProps: { ...STUDIO_TOKEN_DEFAULTS, pageLogo: '', backgroundImage: '' },
    render: ({ children, puck, pageLogo, backgroundImage, ...props }) => {
      const tokens = studioTokenStyle(props);
      const siteFace = siteFaceFromLive(puck?.metadata?.live || {});
      // Pages saved before the tokens may carry these. Each is read from a fixed list,
      // never interpolated, so a stored string cannot reach a style rule.
      const surface = ['glass', 'solid', 'outline'].includes(props.surfaceStyle) ? props.surfaceStyle : 'solid';
      const border = ['subtle', 'defined', 'none'].includes(props.borderWeight) ? props.borderWeight : 'subtle';
      const motionMode = props.motion === 'gentle' ? 'gentle' : 'none';
      const shadow = LEGACY_SHADOW[props.shadowDepth] || LEGACY_SHADOW.soft;
      const font = STUDIO_FACES[props.bodyFace]?.font || LEGACY_FONT[props.fontFamily] || LEGACY_FONT.inter;
      // An attached picture is an upload only. A link is ignored.
      const photo = isUploadedImg(backgroundImage) ? backgroundImage : '';
      return (
        <div
          className="cvx-page relative"
          data-site-face={siteFace}
          data-surface={surface}
          data-border={border}
          data-motion={motionMode}
          style={{
            ...tokens,
            background: tokens['--tok-bg'],
            color: tokens['--tok-text'],
            fontFamily: font,
            fontSize: tokens['--tok-type'],
            ['--page-accent']: tokens['--tok-accent'],
            ['--cvx-content-width']: tokens['--tok-max'],
            ['--cvx-page-gutter']: tokens['--tok-gutter'],
            ['--cvx-block-rhythm']: tokens['--tok-rhythm'],
            ['--cvx-card-radius']: tokens['--tok-radius'],
            ['--cvx-card-shadow']: shadow,
          }}
        >
          {photo && (
            <img src={photo} alt="" aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full object-cover" />
          )}
          {photo && (
            <div aria-hidden="true" className="pointer-events-none absolute inset-0" style={{ background: 'linear-gradient(180deg, rgba(5,5,10,0.28) 0%, rgba(5,5,10,0.72) 100%)' }} />
          )}
          <div className="cvx-page-content" style={{ position: 'relative', zIndex: 10 }}>
            {isUploadedImg(pageLogo) && (
              <div className="flex items-center px-6 py-4">
                <img src={pageLogo} alt="covenant brand logo" className="h-9 max-w-[200px] object-contain" />
              </div>
            )}
            {children}
          </div>
        </div>
      );
    },
  },
  // One visible group: the tool set. Older blocks stay registered so a page that already uses
  // them still renders, but they are not offered as a way to start or fill a page.
  categories: {
    tools: { title: 'Tools', defaultExpanded: true, components: [...STUDIO_TOOL_IDS] },
    other: { visible: false },
  },
  components: {
    HeroImage: {
      label: 'Hero (image)',
      fields: {
        backgroundImageUrl: imageField('Background image (upload, optional)'),
        overlayOpacity: { type: 'select', options: [{ label: 'Light', value: '0.4' }, { label: 'Medium', value: '0.55' }, { label: 'Strong', value: '0.7' }, { label: 'Max', value: '0.82' }] },
        title: { type: 'text' },
        subtitle: { type: 'textarea' },
        ctaLabel: { type: 'text', label: 'Button label (blank to hide)' },
        ctaAction: { type: 'select', options: [{ label: 'Open interact', value: 'interact' }, { label: 'Choose an outcome in Interact', value: 'outcome' }, { label: 'Add KAS to this covenant', value: 'deposit' }, { label: 'Redeem or recover', value: 'spend' }, { label: 'Name the witness', value: 'script_witness' }] },
        accentColor: colorField('Accent color'),
        alignment: { type: 'radio', options: [{ label: 'Left', value: 'left' }, { label: 'Center', value: 'center' }] },
      },
      defaultProps: { backgroundImageUrl: '', overlayOpacity: '0.55', title: '{{name}}', subtitle: 'A live lock on Kaspa. {{total_locked}} locked.', ctaLabel: 'Open', ctaAction: 'interact', accentColor: '#49EACB', alignment: 'center' },
      render: ({ backgroundImageUrl, overlayOpacity, title, subtitle, ctaLabel, ctaAction, accentColor, alignment, puck }) => {
        const live = puck?.metadata?.live || {};
        const ac = SAFE_COLOR(accentColor);
        const ov = parseFloat(overlayOpacity) || 0.55;
        const hasImg = isUploadedImg(backgroundImageUrl);
        const center = alignment !== 'left';
        const overlayStyle = hasImg
          ? { background: `linear-gradient(135deg, rgba(5,5,10,${ov}) 0%, rgba(5,5,10,${Math.min(1, ov + 0.18)}) 100%), url(${backgroundImageUrl}) center/cover no-repeat` }
          : { ['--cvx-hero-accent']: `${ac}28`, ['--cvx-hero-accent-l']: 'rgba(13,148,136,0.16)' };
        return (
          <div
            className={`relative overflow-hidden mx-2 md:mx-4 mb-2 h-[280px] md:h-[420px] flex flex-col justify-center px-7 md:px-12 rounded-2xl ${hasImg ? '' : 'cvx-hero-fallback'} ${center ? 'items-center text-center' : 'items-start text-left'}`}
            style={overlayStyle}
          >
            {/* Vignette. covexPuck.css keeps it dark over a photo (the overlay is
                dark in both themes) and swaps it for a hairline on the light
                no-image fallback, where a black inset over a near-white panel
                read as a grey picture frame around a white halo. */}
            <div className="cvx-hero-vignette absolute inset-0 pointer-events-none" />
            {/* The creator's accent rides in as a CSS var, not as an inline color,
                so the light fallback can darken it to a legible ink instead of
                painting bright teal onto a near-white backdrop. */}
            <h1 className="cvx-hero-title relative text-[28px] md:text-[44px] font-semibold tracking-tight leading-[1.12] mb-3" style={{ ['--cvx-hero-ink']: ac }}><BoundText text={title} live={live} /></h1>
            {subtitle && <p className={`relative text-[15px] md:text-[17px] max-w-2xl mb-6 leading-relaxed cvx-hero-sub ${hasImg ? 'text-[#c8c8cc]' : 'cvx-body'}`}>{resolveTokens(subtitle, live)}</p>}
            {ctaLabel && (
              <Button variant="kaspa" size="xl" shimmer className="relative" onClick={ctaClick(ctaAction, ctaAction === 'deposit' ? null : 'yes', null, live)}>
                {resolveTokens(ctaLabel, live)}
              </Button>
            )}
          </div>
        );
      },
    },
    CTABanner: {
      label: 'CTA Banner',
      fields: {
        headline: { type: 'text' },
        description: { type: 'textarea' },
        buttonLabel: { type: 'text' },
        buttonAction: { type: 'select', options: [{ label: 'Open interact', value: 'interact' }, { label: 'Choose an outcome in Interact', value: 'outcome' }, { label: 'Add KAS to this covenant', value: 'deposit' }, { label: 'Redeem or recover', value: 'spend' }, { label: 'Name the witness', value: 'script_witness' }] },
        backgroundGradient: { type: 'select', options: [{ label: 'Kaspa', value: 'kaspa' }, { label: 'Gold', value: 'gold' }, { label: 'Purple', value: 'purple' }, { label: 'Blue', value: 'blue' }] },
      },
      defaultProps: { headline: 'Ready to join?', description: 'Sign in your own wallet. A built-in lock can hold KAS. A compiled script does not fund. A named resolver may determine an off-chain fact when the covenant requires one. See the enforcement badge on this page.', buttonLabel: 'Get started', buttonAction: 'interact', backgroundGradient: 'kaspa' },
      render: ({ headline, description, buttonLabel, buttonAction, backgroundGradient, puck }) => {
        const live = puck?.metadata?.live || {};
        const cls = CTA_CLASS[backgroundGradient] || CTA_CLASS.kaspa;
        const variant = CTA_BTN_VARIANT[backgroundGradient] || 'kaspa';
        return (
          <div className={`relative overflow-hidden mx-2 md:mx-4 mb-5 rounded-2xl px-7 md:px-12 py-10 md:py-12 flex flex-col md:flex-row items-center justify-between gap-6 ${cls}`}>
            <div className="text-center md:text-left">
              <h2 className="text-2xl md:text-4xl font-black leading-tight cvx-cta-title">{resolveTokens(headline, live)}</h2>
              {description && <p className="cvx-body text-base mt-2 max-w-md">{resolveTokens(description, live)}</p>}
            </div>
            {buttonLabel && (
              <Button variant={variant} size="lg" shimmer className="shrink-0" onClick={ctaClick(buttonAction, buttonAction === 'deposit' ? null : 'yes', null, live)}>
                {resolveTokens(buttonLabel, live)}
              </Button>
            )}
          </div>
        );
      },
    },
    StatBanner: {
      label: 'Big Stat',
      fields: {
        statValue: { type: 'text', label: 'Value (supports {{tokens}})' },
        statLabel: { type: 'text' },
        description: { type: 'textarea' },
        icon: iconField('Icon'),
        highlightColor: { type: 'select', options: [{ label: 'Kaspa green', value: 'kaspa-green' }, { label: 'Gold', value: 'kaspa-gold' }, { label: 'Purple', value: 'purple' }, { label: 'Blue', value: 'blue' }] },
      },
      defaultProps: { statValue: '{{total_locked}}', statLabel: 'Total value locked', description: '', icon: 'Lock', highlightColor: 'kaspa-green' },
      render: ({ statValue, statLabel, description, icon, highlightColor, puck }) => {
        const live = puck?.metadata?.live || {};
        const hlClass = HL_CLASS[highlightColor];
        const inline = hlClass ? undefined : { color: HL_INLINE[highlightColor] || HL_INLINE.purple };
        return (
          <Card className="mx-2 md:mx-4 mb-5 cvx-stat-surface p-8 md:p-12 flex flex-col items-center justify-center text-center">
            <div className="mb-3"><IconOrEmoji name={icon} size={44} className={hlClass} /></div>
            <div className={`text-4xl md:text-6xl font-black mb-2 leading-none ${hlClass || ''}`} style={inline}>{resolveTokens(statValue, live)}</div>
            <div className="text-[11px] font-bold uppercase tracking-[0.2em] cvx-muted">{resolveTokens(statLabel, live)}</div>
            {description && <p className="cvx-body text-sm md:text-base max-w-md mt-4 leading-relaxed">{resolveTokens(description, live)}</p>}
          </Card>
        );
      },
    },
    // ── THE COVENANT DESCRIBES ITSELF ───────────────────────────────────────────────────
    // These four read lib/covenantProfile.js, which classifies a covenant from its REDEEM
    // SCRIPT BYTES (falling back to the indexed type, and saying which it used). They exist
    // because the most important thing a covenant page can tell a stranger is what actually
    // releases the funds, and until now a creator had to type that out by hand and hope they
    // got it right. A block that reads the script cannot get it wrong in the creator's favour.
    //
    // Every one of them renders an honest empty state rather than nothing: a page that
    // silently omits the release condition looks the same as one that never had it.
    ReleaseCondition: {
      label: 'Release condition (live)',
      fields: {
        title: { type: 'text', label: 'Heading' },
        showEvidence: { type: 'radio', label: 'Show how this was determined', options: [{ label: 'Show', value: 'yes' }, { label: 'Hide', value: 'no' }] },
      },
      defaultProps: { title: 'What releases these funds', showEvidence: 'yes' },
      render: ({ title, showEvidence, puck }) => {
        const live = puck?.metadata?.live || {};
        const p = live.profile;
        if (!p) {
          return (
            <div className="cvx-lock-bar">
              <p className="text-[12px] cvx-muted leading-relaxed">The release condition is not available for this covenant.</p>
            </div>
          );
        }
        const refundAge = refundPathAgeNote({
          kind: p.kind,
          confidence: p.confidence,
          minSequence: p.params && p.params.minSequence,
          tipDaa: live.tip_daa,
          utxoDaa: live.utxo_daa,
        });
        const absoluteLocks = absoluteLockTimeNote({
          scores: p.params && p.params.cltvScores,
          tipDaa: live.tip_daa,
        });
        return (
          <div className="cvx-lock-bar">
            <p className="text-[11px] uppercase tracking-widest font-bold cvx-accent-teal mb-2">{resolveTokens(title, live)}</p>
            <p className="text-base font-bold cvx-title mb-1.5">{p.title}</p>
            <p className="text-[13px] cvx-body leading-relaxed mb-3">{p.summary}</p>
            <div className="mb-3">
              <p className="text-[10px] uppercase tracking-widest cvx-faint mb-1">Who can release it</p>
              <p className="text-[12.5px] cvx-body leading-relaxed">{p.releaseCondition}</p>
            </div>
            {refundAge ? (
              <p className="text-[12.5px] cvx-body leading-relaxed mb-3" data-testid="refund-path-age">{refundAge}</p>
            ) : null}
            {absoluteLocks ? (
              <p className="text-[12.5px] cvx-body leading-relaxed mb-3" data-testid="absolute-lock-time">{absoluteLocks}</p>
            ) : null}
            {/* HOW SURE ARE WE. A reading taken from the index is not the same as one taken
                from the bytes consensus enforces, and flattening the two would be the whole
                point of this block quietly lost. */}
            {showEvidence === 'yes' && (
              <p className="text-[11px] cvx-muted leading-relaxed">
                {/* THREE different strengths of claim, kept apart. "verified" is the only one
                    that proves these bytes open these funds: the covenant's own lock is
                    aa20<blake2b256(redeem)>87, so the commitment was recomputed and matched.
                    "script" means a script was parsed but nothing tied it to this covenant. */}
                {p.confidence === 'verified'
                  ? `Verified against this covenant's own lock: ${p.evidence}.`
                  : p.confidence === 'script'
                    ? `Read from a redeem script on record, but not verified against this covenant's lock: ${p.evidence}.`
                    : `Not read from the script. ${p.evidence}.`}
              </p>
            )}
            {/* Everything the chain does NOT prove, listed. A page that drops this is
                presenting a partial reading as a complete one. */}
            {Array.isArray(p.unknowns) && p.unknowns.length > 0 && (
              <ul className="mt-2.5 space-y-1">
                {p.unknowns.map((u, i) => (
                  <li key={i} className="text-[11.5px] cvx-muted leading-relaxed flex gap-2">
                    <span aria-hidden="true" className="cvx-faint">-</span>
                    <span>{u}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      },
    },

    DisclosurePanel: {
      label: 'Disclosure panel (live)',
      fields: {
        title: { type: 'text', label: 'Heading' },
        showUnanswered: { type: 'radio', label: 'Unanswered questions', options: [{ label: 'Show them', value: 'yes' }, { label: 'Hide them', value: 'no' }] },
      },
      // Unanswered questions are SHOWN by default. Hiding them turns a transparency panel
      // into a badge that quietly means nothing, and a visitor reading it as the first is
      // being misled by the surface that claims to be honest.
      defaultProps: { title: 'What the creator has disclosed', showUnanswered: 'yes' },
      render: ({ title, showUnanswered, puck }) => {
        const live = puck?.metadata?.live || {};
        const d = live.disclosure;
        if (!d || !Array.isArray(d.fields) || d.fields.length === 0) {
          return (
            <div className="cvx-panel mx-2 md:mx-4 mb-5 rounded-2xl p-4">
              <p className="text-[12px] cvx-muted leading-relaxed">Nothing has been disclosed about this covenant yet.</p>
            </div>
          );
        }
        const answered = d.fields.filter((f) => f.answered);
        const missing = d.fields.filter((f) => !f.answered);
        return (
          <div className="cvx-panel mx-2 md:mx-4 mb-5 rounded-2xl p-5">
            <div className="flex items-baseline justify-between gap-3 mb-3">
              <p className="text-[11px] uppercase tracking-widest font-bold cvx-accent-teal">{resolveTokens(title, live)}</p>
              <p className="text-[11px] cvx-muted">{answered.length} of {d.fields.length} answered</p>
            </div>
            {answered.length > 0 && (
              <div className="space-y-3">
                {answered.map((f) => (
                  <div key={f.id}>
                    <p className="text-[12px] font-bold cvx-title">{f.question}</p>
                    <p className="text-[12.5px] cvx-body leading-relaxed mt-0.5 whitespace-pre-line">{f.answer}</p>
                  </div>
                ))}
              </div>
            )}
            {showUnanswered === 'yes' && missing.length > 0 && (
              <div className="mt-4 pt-3 border-t cvx-divider">
                <p className="text-[11px] uppercase tracking-widest cvx-faint mb-2">Not written</p>
                <ul className="space-y-1.5">
                  {missing.map((f) => (
                    <li key={f.id} className="text-[12px] cvx-muted leading-relaxed">
                      {f.visitor || f.question}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        );
      },
    },

    TimelockProgress: {
      label: 'Timelock progress (live)',
      fields: {
        title: { type: 'text', label: 'Heading' },
        accentColor: colorField('Accent color'),
      },
      defaultProps: { title: 'Time remaining', accentColor: '#49EACB' },
      render: ({ title, accentColor, puck }) => {
        const live = puck?.metadata?.live || {};
        const p = live.profile;
        const ac = SAFE_COLOR(accentColor, '#49EACB');
        const csvNeed = Number(p?.params?.blocks || live.csv_blocks);
        const now = Number(live.daa_score);
        if (Number.isFinite(csvNeed) && csvNeed > 0) {
          const remaining = live.blocks_remaining === '' || live.blocks_remaining == null
            ? null
            : Number(live.blocks_remaining);
          const aged = live.blocks_aged === '' || live.blocks_aged == null ? null : Number(live.blocks_aged);
          const done = remaining === 0;
          const pct = Number.isFinite(aged) ? Math.min(100, Math.max(0, Math.round((aged / csvNeed) * 100))) : null;
          return (
            <div className="cvx-panel mx-2 md:mx-4 mb-5 rounded-2xl p-5" data-live-trackers="timelock">
              <p className="text-[11px] uppercase tracking-widest font-bold mb-2" style={{ color: ac }}>{resolveTokens(title, live)}</p>
              {done ? (
                <p className="text-base font-bold cvx-title">The lock has elapsed. The key holder can now sign to release the funds.</p>
              ) : (
                <p className="text-base font-bold cvx-title">
                  {remaining == null ? 'Waiting on Kaspa age' : `${remaining.toLocaleString()} blocks remaining`}
                </p>
              )}
              {pct !== null && (
                <div className="cvx-track h-3 w-full rounded-full overflow-hidden mt-3">
                  <div className="h-full transition-all duration-500" style={{ width: `${pct}%`, background: ac }} />
                </div>
              )}
              <div className="flex items-center justify-between mt-2 text-[11px] font-mono cvx-muted">
                <span>age {Number.isFinite(aged) ? aged.toLocaleString() : '…'} / {csvNeed.toLocaleString()}</span>
                <span>now {Number.isFinite(now) ? now.toLocaleString() : 'unknown'}</span>
              </div>
            </div>
          );
        }
        const target = p && p.params ? Number(p.params.lockDaa) : NaN;
        // No committed DAA score means there is no progress to draw. Saying so beats an
        // empty bar, which reads as "zero progress" rather than "no such lock".
        if (!Number.isFinite(target) || target <= 0) {
          return (
            <div className="cvx-panel mx-2 md:mx-4 mb-5 rounded-2xl p-4">
              <p className="text-[12px] cvx-muted leading-relaxed">This covenant does not commit an unlock DAA score that can be read here, so there is no countdown to show.</p>
            </div>
          );
        }
        const remaining = Number.isFinite(now) ? Math.max(0, target - now) : null;
        const done = remaining === 0;
        // Progress is only meaningful with a start. The deploy DAA is the honest one.
        const start = Number(live.deployed_daa);
        const span = Number.isFinite(start) && target > start ? target - start : null;
        const pct = span && Number.isFinite(now) ? Math.min(100, Math.max(0, Math.round(((now - start) / span) * 100))) : null;
        return (
          <div className="cvx-panel mx-2 md:mx-4 mb-5 rounded-2xl p-5">
            <p className="text-[11px] uppercase tracking-widest font-bold mb-2" style={{ color: ac }}>{resolveTokens(title, live)}</p>
            {done ? (
              <p className="text-base font-bold cvx-title">The lock has elapsed. The key holder can now sign to release the funds.</p>
            ) : (
              <p className="text-base font-bold cvx-title">
                {remaining === null ? 'Locked' : `${remaining.toLocaleString()} blocks remaining`}
              </p>
            )}
            {pct !== null && (
              <div className="cvx-track h-3 w-full rounded-full overflow-hidden mt-3">
                <div className="h-full transition-all duration-500" style={{ width: `${pct}%`, background: ac }} />
              </div>
            )}
            <div className="flex items-center justify-between mt-2 text-[11px] font-mono cvx-muted">
              <span>now {Number.isFinite(now) ? now.toLocaleString() : 'unknown'}</span>
              <span>unlocks at {target.toLocaleString()}</span>
            </div>
            {/* The chain proves a BLOCK distance, not a wall-clock date. Kaspa targets ten
                blocks a second, so an estimate is offered as an estimate and never as a
                promise the covenant does not make. */}
            {!done && remaining !== null && (
              <p className="text-[11px] cvx-faint mt-1.5 leading-relaxed">
                At Kaspa's target of ten blocks per second that is roughly {Math.max(1, Math.round(remaining / 10 / 60)).toLocaleString()} minutes, if block production stays on target.
              </p>
            )}
          </div>
        );
      },
    },

    VerifyIt: {
      label: 'Verify it yourself (live)',
      fields: {
        title: { type: 'text', label: 'Heading' },
      },
      defaultProps: { title: 'Do not trust this page. Check it.' },
      // The single most useful block on a money surface: it tells a stranger how to stop
      // relying on the page. Every value below is one the record already carries.
      render: ({ title, puck }) => {
        const live = puck?.metadata?.live || {};
        const addr = String(live.p2sh_address || '');
        const script = String(live.redeem_script_hex || '');
        return (
          <div className="cvx-lock-bar">
            <p className="text-[17px] font-semibold tracking-tight cvx-title mb-2">{resolveTokens(title, live)}</p>
            <p className="text-[13px] cvx-body leading-relaxed mb-3">
              This page is written by the creator. The covenant is not. Anyone can check the two agree.
            </p>
            <div className="border-t border-white/10 text-[13px] cvx-body leading-relaxed">
              <p className="border-b border-white/10 py-2">Take the redeem script below and hash it with blake2b.</p>
              <p className="border-b border-white/10 py-2">Check that hash is the one the covenant address commits to.</p>
              <p className="border-b border-white/10 py-2">Read the script. It is the only thing that can release the funds.</p>
            </div>
            {addr && (
              <div className="mt-4">
                <p className="text-[10px] uppercase tracking-[0.14em] cvx-muted mb-1">Covenant address</p>
                <code className="block font-mono text-[11px] cvx-faint break-all">{addr}</code>
              </div>
            )}
            {script ? (
              <details className="mt-3">
                <summary className="cursor-pointer text-[13px] font-semibold cvx-title">Redeem script</summary>
                <code className="mt-2 block font-mono text-[11px] cvx-faint break-all">{script}</code>
              </details>
            ) : (
              <p className="text-[13px] cvx-muted leading-relaxed mt-3">
                The redeem script for this covenant is not on record here, so steps one and two cannot be carried out from this page. Until it is disclosed, everything above is the creator's word.
              </p>
            )}
          </div>
        );
      },
    },

    // ── BOARDS ──────────────────────────────────────────────────────────────────────────
    // A styled board for a covenant page: chess, checkers, go, or any grid a creator wants.
    // Every visual choice is a field, so the squares, the piece shapes and both piece colours
    // are edited in the Studio without touching code, and the code terminal is there for
    // anything this does not cover.
    //
    // WHAT THIS IS, STATED PLAINLY, because a board on a money surface invites an assumption
    // this cannot meet: it is a PICTURE. There is no game engine here, no match is adjudicated, and
    // the four locks a covenant can deploy (single key, timelock, relative timelock, hashlock)
    // cannot decide who won anything. A creator using this is illustrating what their covenant
    // is about; whatever settles it is the redeem script and whoever holds the keys. The
    // block says so on the page rather than leaving a visitor to guess, and the caption is a
    // field so that sentence can be made specific rather than deleted.
    BoardGrid: {
      label: 'Board',
      fields: {
        preset: {
          type: 'select',
          label: 'Board',
          options: [
            { label: 'Chess (8x8, starting position)', value: 'chess' },
            { label: 'Checkers (8x8, starting position)', value: 'checkers' },
            { label: 'Go (9x9 grid)', value: 'go' },
            { label: 'Tic-tac-toe (3x3)', value: 'tictactoe' },
            { label: 'Backgammon points', value: 'backgammon' },
            { label: 'Empty board', value: 'empty' },
          ],
        },
        size: {
          type: 'select',
          label: 'Grid size',
          options: [
            { label: '6 x 6', value: '6' },
            { label: '8 x 8', value: '8' },
            { label: '10 x 10', value: '10' },
            { label: '9 x 9', value: '9' },
          ],
        },
        lightSquare: colorField('Light square'),
        darkSquare: colorField('Dark square'),
        frameColor: colorField('Board frame'),
        pieceShape: {
          type: 'select',
          label: 'Piece shape',
          options: [
            { label: 'Classic figures', value: 'figures' },
            { label: 'Discs', value: 'disc' },
            { label: 'Squares', value: 'square' },
            { label: 'Rings', value: 'ring' },
          ],
        },
        lightPiece: colorField('Light piece'),
        darkPiece: colorField('Dark piece'),
        caption: { type: 'textarea', label: 'Caption under the board' },
      },
      defaultProps: {
        preset: 'empty',
        size: '8',
        lightSquare: CHESSCOM_LIGHT,
        darkSquare: CHESSCOM_DARK,
        frameColor: CHESSCOM_FRAME,
        pieceShape: 'figures',
        lightPiece: '#F5F5F0',
        darkPiece: '#1A1A20',
        caption: 'A board is a picture on this page. Nothing here decides a winner: what releases these funds is the redeem script and the signatures it requires.',
      },
      render: ({ preset, size, lightSquare, darkSquare, frameColor, pieceShape, lightPiece, darkPiece, caption, puck }) => {
        const live = puck?.metadata?.live || {};
        const lsq = SAFE_COLOR(lightSquare, CHESSCOM_LIGHT);
        const dsq = SAFE_COLOR(darkSquare, CHESSCOM_DARK);
        const frame = SAFE_COLOR(frameColor, CHESSCOM_FRAME);
        const lp = SAFE_COLOR(lightPiece, '#F5F5F0');
        const dp = SAFE_COLOR(darkPiece, '#1A1A20');
        // A preset fixes its own grid so a chess start never lands on a 6x6 board.
        const n = preset === 'chess' || preset === 'checkers' ? 8
          : preset === 'go' ? 9
          : preset === 'tictactoe' ? 3
          : preset === 'backgammon' ? 12
          : Math.max(3, Math.min(12, parseInt(size, 10) || 8));

        // Standard chess back rank, in the order files run. Unicode figures keep this
        // dependency-free and scale cleanly at any board size.
        const BACK = ['rook', 'knight', 'bishop', 'queen', 'king', 'bishop', 'knight', 'rook'];
        const FIG = { king: '♚', queen: '♛', rook: '♜', bishop: '♝', knight: '♞', pawn: '♟', man: '⬤' };

        // occupancy[row][col] -> null | { side: 'light'|'dark', kind }
        const occupancy = [];
        for (let r = 0; r < n; r += 1) {
          const row = [];
          for (let c = 0; c < n; c += 1) {
            let cell = null;
            if (preset === 'chess' && n === 8) {
              if (r === 0) cell = { side: 'dark', kind: BACK[c] };
              else if (r === 1) cell = { side: 'dark', kind: 'pawn' };
              else if (r === 6) cell = { side: 'light', kind: 'pawn' };
              else if (r === 7) cell = { side: 'light', kind: BACK[c] };
            } else if (preset === 'checkers' && n === 8) {
              const dark = (r + c) % 2 === 1;
              if (dark && r < 3) cell = { side: 'dark', kind: 'man' };
              else if (dark && r > 4) cell = { side: 'light', kind: 'man' };
            }
            row.push(cell);
          }
          occupancy.push(row);
        }

        const pieceFor = (cell) => {
          if (!cell) return null;
          const color = cell.side === 'light' ? lp : dp;
          const ring = cell.side === 'light' ? dp : lp;
          if (pieceShape === 'figures') {
            const src = chessComPieceSrc(cell.side, cell.kind);
            if (src) {
              return (
                <img
                  src={src}
                  alt=""
                  draggable={false}
                  style={{ width: '88%', height: '88%', objectFit: 'contain', display: 'block', pointerEvents: 'none' }}
                />
              );
            }
            return (
              <span
                style={{ color, fontSize: `calc(min(72vw, 520px) / ${n} * 0.72)`, lineHeight: 1, textShadow: `0 1px 0 ${ring}33` }}
                aria-hidden="true"
              >
                {FIG[cell.kind] || FIG.man}
              </span>
            );
          }
          const common = { width: '64%', height: '64%', background: pieceShape === 'ring' ? 'transparent' : color };
          const shape = pieceShape === 'square'
            ? { ...common, borderRadius: '12%' }
            : pieceShape === 'ring'
              ? { ...common, borderRadius: '50%', border: `12% solid ${color}`, boxShadow: `inset 0 0 0 3px ${color}` }
              : { ...common, borderRadius: '50%' };
          return <span style={{ ...shape, display: 'block', boxShadow: pieceShape === 'ring' ? shape.boxShadow : `0 1px 3px rgba(0,0,0,0.35)` }} aria-hidden="true" />;
        };

        // Go is played on intersections rather than in cells, so its preset draws a line
        // grid instead of a checkerboard. Rendering it as alternating squares would be a
        // picture of a different game.
        // Go is played on intersections, so it draws a line grid. Tic-tac-toe is drawn the
        // same way: a 3x3 of lines, not a checkerboard, because that is what the game looks
        // like on paper.
        const isLineGrid = preset === 'go' || preset === 'tictactoe';

        return (
          <div className="px-2 md:px-4 mb-5">
            <div
              className="mx-auto rounded-2xl p-3 sm:p-4"
              style={{ background: frame, maxWidth: 'min(92vw, 560px)' }}
            >
              <div
                className="w-full"
                style={{
                  display: 'grid',
                  gridTemplateColumns: `repeat(${n}, 1fr)`,
                  aspectRatio: '1 / 1',
                  background: isLineGrid ? lsq : 'transparent',
                  border: isLineGrid ? `1px solid ${dsq}` : 'none',
                  borderRadius: '4px',
                  overflow: 'hidden',
                }}
                role="img"
                aria-label={`${preset === 'empty' ? 'A' : preset} board, ${n} by ${n}`}
              >
                {occupancy.flatMap((row, r) => row.map((cell, c) => {
                  const dark = (r + c) % 2 === 1;
                  return (
                    <div
                      key={`${r}-${c}`}
                      style={{
                        background: isLineGrid ? 'transparent' : (dark ? dsq : lsq),
                        borderRight: isLineGrid && c < n - 1 ? `1px solid ${dsq}66` : 'none',
                        borderBottom: isLineGrid && r < n - 1 ? `1px solid ${dsq}66` : 'none',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      {pieceFor(cell)}
                    </div>
                  );
                }))}
              </div>
            </div>
            {/* The honesty line. A board invites the assumption that something here PLAYS,
                and nothing does, so the page says what actually settles the covenant. */}
            {caption ? (
              <p className="mt-3 text-center text-[12px] cvx-muted leading-relaxed max-w-xl mx-auto">
                {resolveTokens(caption, live)}
              </p>
            ) : null}
          </div>
        );
      },
    },

    EnforcementBadge: {
      label: 'Enforcement Badge',
      fields: {
        note: { type: 'text', label: 'Caption (optional)' },
      },
      defaultProps: { note: 'How this covenant is enforced' },
      // Honest by construction: the chip reflects ONLY the server-derived
      // enforcement_reality. It is a static disclosure label, never a fund flow.
      // - on-chain     = Kaspa consensus enforces the script (strongest)
      // - oracle/hybrid= an external resolver the deployer binds by pubkey co-signs the outcome
      // - else         = metadata label only (no enforcement claim)
      render: ({ note, puck }) => {
        const live = puck?.metadata?.live || {};
        const er = String(live.enforcement_reality || '').toLowerCase();
        // Word and variant come from lib/enforcement-palette.js; only the sentence
        // below is written here, and only because each tier's real difference belongs
        // in a sentence rather than in a fifth badge word.
        const variant = badgeVariantFor(er);
        const label = badgeTextFor(er);
        let desc = 'A descriptive label; not enforced by the protocol.';
        if (er === 'on-chain') { desc = 'Kaspa consensus enforces the script. Funds move only by satisfying it.'; }
        else if (er === 'hybrid' || er.includes('oracle') || er === 'market') { desc = 'Funds settle in an on-chain transaction. A named resolver may determine the off-chain fact used by the script. Check the disclosed resolver identity and status.'; }
        return (
          <div className="mx-2 md:mx-4 mb-5 flex flex-col items-center text-center gap-2">
            <Badge variant={variant} dot className="text-sm px-3 py-1">{label}</Badge>
            {note && <p className="text-[11px] cvx-muted">{resolveTokens(note, live)}</p>}
            <p className="text-[11px] cvx-faint max-w-md">{desc}</p>
          </div>
        );
      },
    },
    FeatureGrid: {
      label: 'Feature Grid',
      fields: {
        columns: { type: 'select', options: [{ label: '2', value: '2' }, { label: '3', value: '3' }, { label: '4', value: '4' }] },
        features: {
          type: 'array',
          arrayFields: { icon: iconField('Icon'), headline: { type: 'text' }, description: { type: 'textarea' } },
          defaultItemProps: { icon: 'Box', headline: 'Feature', description: 'Describe this feature.' },
        },
      },
      defaultProps: {
        columns: '3',
        features: [
          // NOTE: the "no oracle, no trust" line is qualified to a script-enforced
          // covenant only, so a resolver-attested market can never ship it unqualified.
          { icon: 'Lock', headline: 'The chain enforces the release', description: 'When the covenant is script-enforced, funds move only by satisfying the script, no oracle, no trust in Covex. When it is resolver-resolved or resolver-attested instead, the deployer-bound resolver (bound by pubkey at deploy) is the trust assumption, not Covex. See the enforcement badge on this page (script-enforced or resolver-attested).' },
          { icon: 'Zap', headline: 'Kaspa settlement', description: 'Funds settle in an on-chain transaction. A named resolver may determine an off-chain fact when disclosed.' },
          { icon: 'ShieldCheck', headline: 'Non-custodial', description: 'You sign in your own wallet. Keys never leave your device. The enforcement badge on this page shows whether release depends on the script alone or on a bound resolver.' },
        ],
      },
      render: ({ columns, features, puck }) => {
        const live = puck?.metadata?.live || {};
        return (
          <div className={`grid grid-cols-1 ${COL_CLASS[columns] || COL_CLASS['3']} gap-4 px-2 md:px-4 mb-5`}>
            {(features || []).map((f, i) => (
              <Card key={i} hover className="p-6">
                <div className="cvx-icon-chip mb-4"><IconOrEmoji name={f.icon} emoji={f.iconEmoji} size={24} /></div>
                <h3 className="text-lg font-bold cvx-title mb-1.5">{resolveTokens(f.headline, live)}</h3>
                <p className="text-sm cvx-body leading-relaxed">{resolveTokens(f.description, live)}</p>
              </Card>
            ))}
          </div>
        );
      },
    },
    // The block id stays GlowCard so saved pages keep resolving; it renders as a plain card
    // (hairline border in the accent, icon in the accent, no halo) since the coloured
    // box-shadow was removed by owner decision (2026-09-06).
    GlowCard: {
      label: 'Highlight cards',
      fields: {
        columns: { type: 'select', options: [{ label: '2', value: '2' }, { label: '3', value: '3' }] },
        accentColor: colorField('Accent'),
        cards: {
          type: 'array',
          arrayFields: { icon: iconField('Icon'), headline: { type: 'text' }, description: { type: 'textarea' } },
          defaultItemProps: { icon: 'Zap', headline: 'Highlight', description: 'Describe this highlight.' },
        },
      },
      defaultProps: {
        columns: '3',
        accentColor: '#49EACB',
        cards: [
          { icon: 'ShieldCheck', headline: 'Non-custodial', description: 'You sign in your own wallet. Keys never leave your device.' },
          { icon: 'Zap', headline: 'Kaspa settlement', description: 'Funds settle in an on-chain transaction. A named resolver may determine an off-chain fact when disclosed.' },
          { icon: 'Lock', headline: 'On-chain transaction', description: 'The settlement transaction and its outputs are verifiable on the explorer.' },
        ],
      },
      render: ({ columns, accentColor, cards, puck }) => {
        const live = puck?.metadata?.live || {};
        // SAFE_COLOR, like every other colour-bearing block in this file. This was the single
        // exception: the raw field value went straight into borderColor / boxShadow / background,
        // and the colour field stores free text, so anything typed there landed unvalidated in a
        // style attribute on a page served to every visitor.
        const ac = SAFE_COLOR(accentColor, '#49EACB');
        return (
          <div className={`grid grid-cols-1 ${COL_CLASS[columns] || COL_CLASS['3']} gap-4 px-2 md:px-4 mb-5`}>
            {(cards || []).map((c, i) => (
              <div key={i} className="relative rounded-2xl p-6 border cvx-panel overflow-hidden" style={{ borderColor: ac }}>
                <div className="relative z-10">
                  <div className="cvx-icon-chip mb-4" style={{ color: ac }}><IconOrEmoji name={c.icon} emoji={c.iconEmoji} size={24} /></div>
                  <h3 className="text-lg font-bold cvx-title mb-1.5">{resolveTokens(c.headline, live)}</h3>
                  <p className="text-sm cvx-body leading-relaxed">{resolveTokens(c.description, live)}</p>
                </div>
              </div>
            ))}
          </div>
        );
      },
    },
    PricingTier: {
      label: 'Pricing Tiers',
      fields: {
        columns: { type: 'select', options: [{ label: '2', value: '2' }, { label: '3', value: '3' }] },
        tiers: {
          type: 'array',
          arrayFields: {
            name: { type: 'text' },
            price: { type: 'text', label: 'Price (supports {{tokens}})' },
            cadence: { type: 'text', label: 'Cadence (e.g. per entry)' },
            featured: { type: 'radio', options: [{ label: 'Featured', value: 'yes' }, { label: 'Normal', value: 'no' }] },
            tier: { type: 'select', label: 'Featured accent', options: [{ label: 'Builder', value: 'builder' }, { label: 'Pro', value: 'pro' }, { label: 'Max', value: 'max' }] },
            perks: { type: 'textarea', label: 'Perks (one per line)' },
            ctaLabel: { type: 'text', label: 'Button label (blank to hide)' },
            ctaAction: { type: 'select', options: [{ label: 'Open interact', value: 'interact' }, { label: 'Add KAS to this covenant', value: 'deposit' }, { label: 'Redeem or recover', value: 'spend' }] },
            amount: { type: 'text', label: 'Suggested amount (KAS, optional)' },
          },
          defaultItemProps: { name: 'Entry', price: '10', cadence: 'KAS per entry', featured: 'no', tier: 'builder', perks: 'Read the redeem script\nThe wallet signs before KAS moves\nA compiled script does not fund', ctaLabel: 'Join', ctaAction: 'interact', amount: '' },
        },
      },
      defaultProps: {
        columns: '3',
        tiers: [
          { name: 'Bronze', price: '10', cadence: 'KAS per entry', featured: 'no', tier: 'builder', perks: 'Read the redeem script\nThe wallet signs before KAS moves', ctaLabel: 'Join', ctaAction: 'interact', amount: '10' },
          { name: 'Silver', price: '50', cadence: 'KAS per entry', featured: 'yes', tier: 'pro', perks: 'Read the redeem script\nThe wallet signs before KAS moves\nA compiled script does not fund', ctaLabel: 'Join', ctaAction: 'interact', amount: '50' },
          { name: 'Gold', price: '100', cadence: 'KAS per entry', featured: 'no', tier: 'max', perks: 'Read the redeem script\nThe wallet signs before KAS moves\nA compiled script does not fund', ctaLabel: 'Join', ctaAction: 'interact', amount: '100' },
        ],
      },
      render: ({ columns, tiers, puck }) => {
        const live = puck?.metadata?.live || {};
        return (
          <div className={`grid grid-cols-1 ${COL_CLASS[columns] || COL_CLASS['3']} gap-4 px-2 md:px-4 mb-5`}>
            {(tiers || []).map((t, i) => {
              const featured = t.featured === 'yes';
              const perks = String(t.perks || '').split('\n').map((s) => s.trim()).filter(Boolean);
              return (
                <Card key={i} hover accent={featured ? '#49EACB' : undefined} className={`pricing-tier-card p-6 flex flex-col ${featured ? `tier-accent-${t.tier || 'pro'}` : ''}`}>
                  <p className="text-[11px] font-bold uppercase tracking-[0.18em] cvx-muted">{resolveTokens(t.name, live)}</p>
                  <div className="mt-2 mb-1 flex items-end gap-1.5">
                    <span className="text-3xl md:text-4xl font-black cvx-title">{resolveTokens(t.price, live)}</span>
                    {t.cadence && <span className="text-xs cvx-muted mb-1.5">{resolveTokens(t.cadence, live)}</span>}
                  </div>
                  <ul className="mt-3 space-y-1.5 flex-1">
                    {perks.map((p, j) => (
                      <li key={j} className="flex items-start gap-2 text-sm cvx-body">
                        <Check size={15} className="cvx-accent-teal shrink-0 mt-0.5" aria-hidden="true" />
                        <span>{resolveTokens(p, live)}</span>
                      </li>
                    ))}
                  </ul>
                  {t.ctaLabel && (
                    <Button variant={featured ? 'kaspa' : 'glass'} size="lg" className="mt-5 w-full" onClick={ctaClick(t.ctaAction, t.ctaAction === 'deposit' ? null : 'yes', t.amount, live)}>
                      {resolveTokens(t.ctaLabel, live)}
                    </Button>
                  )}
                </Card>
              );
            })}
          </div>
        );
      },
    },
    Testimonials: {
      label: 'Quotes / Testimonials',
      fields: {
        columns: { type: 'select', options: [{ label: '1', value: '1' }, { label: '2', value: '2' }, { label: '3', value: '3' }] },
        quotes: {
          type: 'array',
          arrayFields: { quote: { type: 'textarea' }, author: { type: 'text' }, role: { type: 'text', label: 'Role / handle' } },
          defaultItemProps: { quote: 'A clean, honest, non-custodial way to settle on Kaspa.', author: 'Anon', role: 'Player' },
        },
      },
      defaultProps: {
        columns: '2',
        quotes: [
          { quote: 'A clean, honest, non-custodial way to settle on Kaspa.', author: 'Anon', role: 'Player' },
          { quote: 'Everything is on the explorer. No trust required.', author: 'Builder', role: 'Creator' },
        ],
      },
      render: ({ columns, quotes, puck }) => {
        const live = puck?.metadata?.live || {};
        const colCls = columns === '1' ? '' : (COL_CLASS[columns] || COL_CLASS['2']);
        return (
          <div className={`grid grid-cols-1 ${colCls} gap-4 px-2 md:px-4 mb-5`}>
            {(quotes || []).map((q, i) => (
              <Card key={i} className="p-6">
                <Quote size={22} className="cvx-accent-teal mb-3" aria-hidden="true" />
                <p className="cvx-body text-base leading-relaxed mb-4">{resolveTokens(q.quote, live)}</p>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold cvx-title">{resolveTokens(q.author, live)}</span>
                  {q.role && <span className="text-xs cvx-muted">{resolveTokens(q.role, live)}</span>}
                </div>
              </Card>
            ))}
          </div>
        );
      },
    },
    ComparisonTable: {
      label: 'Comparison table',
      fields: {
        title: { type: 'text' },
        colA: { type: 'text', label: 'Column A header' },
        colB: { type: 'text', label: 'Column B header' },
        colC: { type: 'text', label: 'Column C header (blank to hide)' },
        highlight: { type: 'select', options: [{ label: 'None', value: 'none' }, { label: 'Column A', value: 'a' }, { label: 'Column B', value: 'b' }, { label: 'Column C', value: 'c' }] },
        rows: {
          type: 'array',
          arrayFields: { feature: { type: 'text' }, a: { type: 'text', label: 'A (yes / no / text)' }, b: { type: 'text', label: 'B (yes / no / text)' }, c: { type: 'text', label: 'C (yes / no / text)' } },
          defaultItemProps: { feature: 'Feature', a: 'yes', b: 'no', c: '' },
        },
      },
      defaultProps: {
        title: 'How it compares',
        colA: 'Covex', colB: 'Elsewhere', colC: '',
        highlight: 'a',
        rows: [
          { feature: 'Non-custodial (you sign)', a: 'yes', b: 'no', c: '' },
          { feature: 'On-chain, verifiable', a: 'yes', b: 'no', c: '' },
          { feature: 'One-time payment', a: 'yes', b: 'sometimes', c: '' },
          { feature: 'No account required', a: 'yes', b: 'no', c: '' },
        ],
      },
      render: ({ title, colA, colB, colC, highlight, rows, puck }) => {
        const live = puck?.metadata?.live || {};
        const cols = [['a', colA], ['b', colB], ['c', colC]].filter(([, label]) => label && String(label).trim());
        const list = rows || [];
        const cell = (v) => {
          const t = String(v ?? '').trim().toLowerCase();
          if (t === 'yes' || t === 'true' || t === 'y') return (<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="inline text-kaspa-green" aria-label="yes"><path d="M20 6 9 17l-5-5" /></svg>);
          if (t === 'no' || t === 'false' || t === 'n' || t === '') return (<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" className="inline cvx-faint" aria-label="no"><path d="M5 12h14" /></svg>);
          return <span className="text-sm cvx-title">{resolveTokens(String(v), live)}</span>;
        };
        return (
          <div className="px-2 md:px-4 mb-5">
            {title && <h3 className="text-lg font-bold cvx-title mb-4 px-1 text-center">{resolveTokens(title, live)}</h3>}
            <Card className="overflow-x-auto p-0">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-white/10 light:border-slate-200">
                    <th className="p-3 text-[11px] uppercase tracking-widest cvx-faint font-bold">Feature</th>
                    {cols.map(([key, label]) => (
                      <th key={key} className={`p-3 text-center text-xs font-bold ${highlight === key ? 'cvx-accent-teal' : 'cvx-title'}`}>{resolveTokens(String(label), live)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {list.map((r, i) => (
                    <tr key={i} className="border-b border-white/10 light:border-slate-200 last:border-0">
                      <td className="p-3 text-sm cvx-body">{resolveTokens(r.feature, live)}</td>
                      {cols.map(([key]) => (
                        <td key={key} className={`p-3 text-center ${highlight === key ? 'cvx-panel-soft' : ''}`}>{cell(r[key])}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </div>
        );
      },
    },
    SocialLinks: {
      label: 'Social Links',
      fields: {
        alignment: { type: 'radio', options: [{ label: 'Left', value: 'left' }, { label: 'Center', value: 'center' }] },
        x: { type: 'text', label: 'X / Twitter URL (https)' },
        discord: { type: 'text', label: 'Discord URL (https)' },
        telegram: { type: 'text', label: 'Telegram URL (https)' },
        github: { type: 'text', label: 'GitHub URL (https)' },
        website: { type: 'text', label: 'Web address (https)' },
      },
      defaultProps: { alignment: 'center', x: '', discord: '', telegram: '', github: '', website: '' },
      render: ({ alignment, x, discord, telegram, github, website }) => {
        // Only absolute https links render; every anchor is target=_blank + rel hardened.
        // (This lucide build has no Twitter/GitHub brand glyphs; use X + GitBranch.)
        const links = [
          { url: x, Icon: X, label: 'X' },
          { url: discord, Icon: MessageCircle, label: 'Discord' },
          { url: telegram, Icon: Send, label: 'Telegram' },
          { url: github, Icon: GitBranch, label: 'GitHub' },
          { url: website, Icon: Globe, label: 'Interface' },
        ].filter((l) => isHttpsLink(l.url));
        if (links.length === 0) return placeholder('Add at least one https social link in the editor.');
        return (
          <div className={`flex flex-wrap gap-3 px-4 mb-5 ${alignment === 'center' ? 'justify-center' : 'justify-start'}`}>
            {links.map((l, i) => (
              <a key={i} href={l.url} target="_blank" rel="noopener noreferrer nofollow" aria-label={l.label}
                className="cvx-social inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold transition-all">
                <l.Icon size={16} aria-hidden="true" /> {l.label}
              </a>
            ))}
          </div>
        );
      },
    },
    Footer: {
      label: 'Footer',
      fields: {
        text: { type: 'text', label: 'Footer text (supports {{tokens}})' },
        showNetwork: { type: 'radio', options: [{ label: 'Show network', value: 'yes' }, { label: 'Hide', value: 'no' }] },
      },
      defaultProps: { text: '{{name}}, Covenant on Kaspa', showNetwork: 'no' },
      render: ({ text, showNetwork, puck }) => {
        const live = puck?.metadata?.live || {};
        return (
          <div className="cvx-lock-bar text-left">
            <p className="text-xs">{resolveTokens(text, live)}</p>
            {showNetwork === 'yes' && <p className="text-[11px] cvx-faint mt-1.5">{resolveTokens('{{total_locked}}', live)} locked</p>}
          </div>
        );
      },
    },
    ImageGallery: {
      label: 'Image Gallery',
      fields: {
        columns: { type: 'select', options: [{ label: '2', value: '2' }, { label: '3', value: '3' }, { label: '4', value: '4' }] },
        images: { type: 'array', arrayFields: { url: imageField('Image (upload)'), caption: { type: 'text' } }, defaultItemProps: { url: '', caption: '' } },
      },
      defaultProps: { columns: '3', images: [{ url: '', caption: '' }, { url: '', caption: '' }, { url: '', caption: '' }] },
      render: ({ columns, images }) => {
        const imgs = (images || []).filter((i) => isUploadedImg(i.url));
        if (imgs.length === 0) return placeholder('Upload images relevant to this covenant');
        // Tiles used to be links that opened the image address in a new tab. An uploaded
        // image has no address a tab can open (a data: URI is not navigable), so they are
        // plain figures now.
        return (
          <div className={`grid grid-cols-2 ${COL_CLASS[columns] || COL_CLASS['3']} gap-3 px-2 md:px-4 mb-5`}>
            {imgs.map((im, i) => (
              <figure key={i} className="relative block m-0 aspect-video rounded-xl overflow-hidden border border-white/[0.08] light:border-slate-200">
                <img src={im.url} alt={im.caption || 'gallery image'} className="w-full h-full object-cover" loading="lazy" decoding="async" />
                {im.caption && <figcaption className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/70 to-transparent text-[11px] text-gray-200 px-2 py-1.5">{im.caption}</figcaption>}
              </figure>
            ))}
          </div>
        );
      },
    },
    Carousel: {
      label: 'Carousel',
      fields: {
        images: { type: 'array', arrayFields: { url: imageField('Image (upload)'), caption: { type: 'text' } }, defaultItemProps: { url: '', caption: '' } },
        autoplay: { type: 'radio', options: [{ label: 'Autoplay', value: 'yes' }, { label: 'Manual', value: 'no' }] },
      },
      defaultProps: { images: [{ url: '', caption: '' }, { url: '', caption: '' }], autoplay: 'no' },
      render: ({ images, autoplay }) => <CarouselBlock images={images} autoplay={autoplay} />,
    },
    LogoStrip: {
      label: 'Logo Strip',
      fields: {
        title: { type: 'text' },
        logos: { type: 'array', arrayFields: { url: imageField('Logo (upload)') }, defaultItemProps: { url: '' } },
      },
      defaultProps: { title: 'Trusted by', logos: [{ url: '' }, { url: '' }, { url: '' }, { url: '' }] },
      render: ({ title, logos }) => {
        const ls = (logos || []).filter((l) => isUploadedImg(l.url));
        return (
          <div className="px-2 md:px-4 mb-5 py-6">
            {title && <p className="text-center text-[11px] font-bold uppercase tracking-[0.2em] cvx-muted mb-6">{title}</p>}
            {ls.length === 0 ? placeholder('Upload logos') : (
              <div className="flex flex-wrap items-center justify-center gap-4">
                {ls.map((l, i) => (
                  <div key={i} className="cvx-panel-soft h-16 px-4 flex items-center justify-center rounded-xl transition-all">
                    <img src={l.url} alt="partner logo" className="max-h-10 max-w-[120px] object-contain opacity-80 hover:opacity-100 transition-opacity" loading="lazy" decoding="async" />
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      },
    },
    Marquee: {
      label: 'Marquee / Ticker',
      fields: {
        items: { type: 'array', arrayFields: { text: { type: 'text', label: 'Item (supports {{tokens}})' } }, defaultItemProps: { text: 'Listed in the explorer' } },
        badge: { type: 'text', label: 'Badge label' },
      },
      defaultProps: {
        badge: 'FEED',
        items: [
          { text: '{{total_locked}} locked' },
          { text: '{{tx_count}} on-chain actions' },
          { text: 'Status: {{status}}' },
        ],
      },
      render: ({ items, badge, puck }) => {
        const live = puck?.metadata?.live || {};
        const its = (items || []).map((i) => resolveTokens(i.text, live)).filter(Boolean);
        if (its.length === 0) return null;
        // Duplicate the row so the -50% scroll wraps seamlessly (matches.ticker-track).
        const loop = [...its, ...its];
        return (
          <div className="mx-2 md:mx-4 mb-5">
            <div className="ticker-shell">
              <div className="ticker-badge">
                <span className="text-[10px] font-bold uppercase tracking-widest cvx-muted">{badge || 'FEED'}</span>
              </div>
              <div className="ticker-mask">
                <div className="ticker-track">
                  {loop.map((t, i) => (
                    <span key={i} className="ticker-item"><span className="text-xs cvx-body">{t}</span></span>
                  ))}
                </div>
              </div>
            </div>
          </div>
        );
      },
    },
    Timeline: {
      label: 'Timeline / Roadmap',
      fields: {
        title: { type: 'text' },
        steps: {
          type: 'array',
          arrayFields: {
            label: { type: 'text' },
            detail: { type: 'textarea' },
            state: { type: 'select', options: [{ label: 'Done', value: 'done' }, { label: 'Active', value: 'active' }, { label: 'Upcoming', value: 'upcoming' }] },
          },
          defaultItemProps: { label: 'Milestone', detail: 'Describe this milestone.', state: 'upcoming' },
        },
      },
      defaultProps: {
        title: 'Roadmap',
        steps: [
          { label: 'Deployed', detail: 'Covenant locked on the Kaspa BlockDAG.', state: 'done' },
          { label: 'Open', detail: 'Participants join on this page.', state: 'active' },
          { label: 'Settle', detail: 'The script pays only when it names every winner and every output.', state: 'upcoming' },
        ],
      },
      render: ({ title, steps, puck }) => {
        const live = puck?.metadata?.live || {};
        const list = steps || [];
        const dotColor = (s) => (s === 'done' ? '#49EACB' : s === 'active' ? '#E8AF34' : 'rgba(148,163,184,0.6)');
        return (
          <div className="cvx-panel mx-2 md:mx-4 mb-5 rounded-2xl p-5">
            {title && <h3 className="text-lg font-semibold tracking-tight cvx-title mb-4">{resolveTokens(title, live)}</h3>}
            <div className="relative pl-6">
              <div className="cvx-timeline-rail absolute left-[7px] top-1 bottom-1 w-0.5 rounded-full" />
              <div className="space-y-5">
                {list.map((s, i) => (
                  <div key={i} className="relative">
                    <span className="absolute -left-6 top-1 w-3.5 h-3.5 rounded-full border-2" style={{ borderColor: dotColor(s.state), background: s.state === 'upcoming' ? 'transparent' : dotColor(s.state) }} />
                    <p className="text-sm font-bold cvx-title">{resolveTokens(s.label, live)}{s.state === 'active' && <span className="ml-2 text-[10px] font-bold uppercase tracking-widest cvx-accent-gold">Now</span>}</p>
                    {s.detail && <p className="text-xs cvx-muted mt-0.5 leading-relaxed">{resolveTokens(s.detail, live)}</p>}
                  </div>
                ))}
              </div>
            </div>
          </div>
        );
      },
    },
    ProcessFlow: {
      label: 'Process flow (horizontal)',
      fields: {
        title: { type: 'text' },
        steps: {
          type: 'array',
          arrayFields: {
            label: { type: 'text' },
            detail: { type: 'textarea' },
          },
          defaultItemProps: { label: 'Step', detail: 'Describe this step.' },
        },
      },
      defaultProps: {
        title: 'How it works',
        steps: [
          { label: 'Lock', detail: 'A built-in lock can hold KAS. A compiled script does not fund.' },
          { label: 'Act', detail: 'Participants sign in their own wallet.' },
          { label: 'Settle', detail: 'The script pays only when it names every winner and every output.' },
        ],
      },
      render: ({ title, steps, puck }) => {
        const live = puck?.metadata?.live || {};
        const list = steps || [];
        return (
          <div className="cvx-lock-bar">
            {title && <h3 className="text-lg font-semibold tracking-tight cvx-title mb-4">{resolveTokens(title, live)}</h3>}
            <ol className="flex flex-col sm:flex-row items-stretch gap-4 sm:gap-0">
              {list.map((s, i) => (
                <li key={i} className="relative flex-1 flex flex-col items-center text-center px-2">
                  {i > 0 && <span aria-hidden="true" className="cvx-timeline-rail hidden sm:block absolute left-0 top-4 -translate-y-1/2 w-full h-0.5" />}
                  <span className="relative z-10 mb-2 inline-flex h-8 w-8 items-center justify-center rounded-full text-[13px] font-semibold tabular-nums leading-none" style={{ background: '#49EACB', color: '#04120e' }}>{i + 1}</span>
                  <p className="text-sm font-semibold cvx-title">{resolveTokens(s.label, live)}</p>
                  {s.detail && <p className="text-[13px] cvx-body mt-0.5 leading-relaxed max-w-[24ch]">{resolveTokens(s.detail, live)}</p>}
                </li>
              ))}
            </ol>
          </div>
        );
      },
    },
    SectionBackground: {
      label: 'Section Background',
      // Named background presets are gone. A section reads the surface and radius tokens.
      fields: {
        rounded: { type: 'radio', options: [{ label: 'Rounded', value: 'yes' }, { label: 'Flush', value: 'no' }] },
      },
      defaultProps: { rounded: 'yes' },
      render: ({ rounded, puck }) => {
        const Inner = puck?.renderDropZone || (() => null);
        return (
          <div className="relative overflow-hidden mb-5" style={{ background: 'var(--tok-surface, #0D1117)', borderRadius: rounded === 'yes' ? 'var(--tok-radius, 12px)' : 0 }}>
            <div className="relative z-10 py-4">
              <Inner zone="section" />
            </div>
          </div>
        );
      },
    },
    Tabs: {
      label: 'Tabs',
      fields: {
        tabs: {
          type: 'array',
          arrayFields: { label: { type: 'text' }, body: { type: 'textarea' } },
          defaultItemProps: { label: 'Tab', body: 'Tab content goes here.' },
        },
      },
      defaultProps: {
        tabs: [
          { label: 'How it works', body: 'Sign in your own wallet. A built-in lock can hold KAS. A compiled script does not fund.' },
          { label: 'Payouts', body: 'Funds settle in an on-chain transaction. A named resolver may determine an off-chain fact when the covenant requires one.' },
        ],
      },
      render: ({ tabs, puck }) => <TabsBlock tabs={tabs} live={puck?.metadata?.live || {}} />,
    },
    Accordion: {
      label: 'Accordion / FAQ',
      fields: {
        title: { type: 'text' },
        items: {
          type: 'array',
          arrayFields: { q: { type: 'text', label: 'Question' }, a: { type: 'textarea', label: 'Answer' } },
          defaultItemProps: { q: 'How do payouts work?', a: 'Funds settle in an on-chain transaction. A named resolver may determine an off-chain fact when the covenant requires one.' },
        },
      },
      defaultProps: {
        title: 'Frequently asked',
        items: [
          { q: 'Is this non-custodial?', a: 'Yes. You sign in your own wallet; keys never leave your device.' },
          { q: 'How is the outcome enforced?', a: 'Funds settle in an on-chain transaction. A named resolver may determine an off-chain fact when the covenant requires one. See the enforcement badge and resolver disclosure.' },
        ],
      },
      render: ({ title, items, puck }) => <AccordionBlock title={title} items={items} live={puck?.metadata?.live || {}} />,
    },
    Hero: {
      label: 'Hero (text)',
      fields: {
        title: { type: 'text' },
        subtitle: { type: 'textarea' },
        alignment: { type: 'radio', options: [{ label: 'Left', value: 'left' }, { label: 'Center', value: 'center' }] },
        accent: colorField('Accent color (optional)'),
      },
      defaultProps: { title: 'My Covenant', subtitle: 'A page for a covenant on Kaspa. The wallet signs before KAS moves.', alignment: 'center', accent: '' },
      render: ({ title, subtitle, alignment, accent, puck }) => {
        const live = puck?.metadata?.live || {};
        const accentSafe = accent && accent.trim() ? SAFE_COLOR(accent) : '';
        return (
          <div className={`py-10 px-4 ${align(alignment)}`}>
            <h1 className="text-3xl sm:text-4xl font-black cvx-title mb-3" style={accentSafe ? { color: accentSafe } : {}}>{resolveTokens(title, live)}</h1>
            {subtitle && <p className="cvx-body max-w-xl text-base leading-relaxed mx-auto">{resolveTokens(subtitle, live)}</p>}
          </div>
        );
      },
    },
    Heading: {
      label: 'Heading',
      fields: { text: { type: 'text' }, size: { type: 'select', options: [{ label: 'Large', value: 'lg' }, { label: 'Medium', value: 'md' }] } },
      defaultProps: { text: 'Section title', size: 'md' },
      render: ({ text, size, puck }) => (
        <h2 className={`font-bold cvx-title px-4 mt-6 mb-2 ${size === 'lg' ? 'text-2xl' : 'text-xl'}`}>{resolveTokens(text, puck?.metadata?.live || {})}</h2>
      ),
    },
    Paragraph: {
      label: 'Paragraph',
      fields: { text: { type: 'textarea' } },
      defaultProps: { text: 'Describe how your covenant works, who can join, and how it resolves.' },
      render: ({ text, puck }) => <p className="text-sm cvx-body leading-relaxed px-4 mb-3 whitespace-pre-wrap">{resolveTokens(text, puck?.metadata?.live || {})}</p>,
    },
    RichText: {
      label: 'Rich Text (markdown)',
      fields: { markdown: { type: 'textarea', label: 'Markdown (links forced https, no raw HTML)' } },
      defaultProps: { markdown: '**Bold**, *italic*, `code`, and [links](https://kaspa.org) are supported.\n\nThe script is the release rule.\n\nThis page is how a visitor meets it.' },
      // The ONLY HTML surface in the catalog. snarkdown -> strict allowlist sanitizer
      // (p/strong/em/ul/ol/li/a/code/br only; https links; no on*/style/script/iframe).
      render: ({ markdown, puck }) => {
        const live = puck?.metadata?.live || {};
        const html = renderSafeMarkdown(resolveTokens(String(markdown || ''), live));
        if (!html) return null;
        return <div className="cvx-prose text-sm px-4 mb-4" dangerouslySetInnerHTML={{ __html: html }} />;
      },
    },
    BulletList: {
      label: 'Ruled lines',
      fields: { items: { type: 'array', arrayFields: { text: { type: 'text' } }, defaultItemProps: { text: 'A rule of this covenant' } } },
      defaultProps: { items: [{ text: 'Read the redeem script before you send KAS.' }, { text: 'A compiled script does not fund.' }] },
      render: ({ items, puck }) => {
        const live = puck?.metadata?.live || {};
        return (
          <div className="mb-3 border-t border-white/10">
            {(items || []).map((i, idx) => (
              <p key={idx} className="border-b border-white/10 py-2 text-sm cvx-body">{resolveTokens(i.text, live)}</p>
            ))}
          </div>
        );
      },
    },
    FAQItem: {
      label: 'FAQ Item',
      fields: { question: { type: 'text' }, answer: { type: 'textarea' } },
      defaultProps: { question: 'How do payouts work?', answer: 'Funds settle in an on-chain transaction. A named resolver may determine an off-chain fact when the covenant requires one.' },
      render: ({ question, answer, puck }) => {
        const live = puck?.metadata?.live || {};
        return (
          <div className="cvx-panel mx-4 mb-2 rounded-xl p-4">
            <p className="text-sm font-bold cvx-title mb-1">{resolveTokens(question, live)}</p>
            <p className="text-xs cvx-muted leading-relaxed">{resolveTokens(answer, live)}</p>
          </div>
        );
      },
    },
    ImageBlock: {
      label: 'Image',
      fields: { url: imageField('Image (upload)'), caption: { type: 'text' }, rounded: { type: 'radio', options: [{ label: 'Rounded', value: 'yes' }, { label: 'Square', value: 'no' }] } },
      defaultProps: { url: '', caption: '', rounded: 'yes' },
      render: ({ url, caption, rounded }) => {
        if (!isUploadedImg(url)) return placeholder('Upload an image relevant to this covenant');
        return (
          <figure className="mx-4 mb-3">
            <img src={url} alt={caption || 'covenant image'} className={`w-full max-h-96 object-cover border border-white/10 light:border-slate-200 ${rounded === 'yes' ? 'rounded-2xl' : ''}`} />
            {caption && <figcaption className="text-[11px] cvx-faint mt-1 text-center">{caption}</figcaption>}
          </figure>
        );
      },
    },
    Video: {
      label: 'Video (YouTube / Vimeo)',
      fields: {
        url: { type: 'text', label: 'Video URL (YouTube or Vimeo only)' },
        caption: { type: 'text' },
        aspect: { type: 'radio', options: [{ label: '16:9', value: '16x9' }, { label: '4:3', value: '4x3' }] },
      },
      defaultProps: { url: '', caption: '', aspect: '16x9' },
      // The embed src is ALWAYS a platform-built provider URL (parseVideoEmbed), never the
      // creator's raw string, and the frame is cross-origin (youtube-nocookie / vimeo) and
      // sandboxed, so it can neither reach this document nor be pointed anywhere else.
      // The frame mounts only when the reader presses play (VideoFacade): a page load
      // contacts neither provider, and the cover names the host the press will load.
      render: ({ url, caption, aspect }) => {
        const embed = parseVideoEmbed(url);
        if (!embed) return placeholder('Paste a YouTube or Vimeo link (https). Only those two providers embed, in a sandboxed frame, and only once a reader presses play.');
        return (
          <VideoFacade
            src={embed.src}
            title={caption || embed.title}
            provider={embed.title.replace(/ video$/, '')}
            caption={caption}
            aspect={aspect}
          />
        );
      },
    },
    StatRow: {
      label: 'Stats Row (live)',
      fields: { stats: { type: 'array', arrayFields: { label: { type: 'text' }, value: { type: 'text', label: 'Value (supports {{tokens}})' } }, defaultItemProps: { label: 'Stat', value: '0' } } },
      defaultProps: { stats: [{ label: 'Locked', value: '{{total_locked}}' }, { label: 'Status', value: '{{status}}' }, { label: 'Actions', value: '{{tx_count}}' }] },
      render: ({ stats, puck }) => {
        const live = puck?.metadata?.live || {};
        const items = (stats || []).slice(0, 6);
        const n = items.length;
        // Responsive columns: 2-up on phones (readable, not a cramped 3-across), fanning out on
        // larger screens. Was a hardcoded grid-cols-3 that squeezed stat cards on mobile.
        const colClass = n <= 1 ? 'grid-cols-1'
          : n === 2 ? 'grid-cols-2'
          : n === 4 ? 'grid-cols-2 lg:grid-cols-4'
          : 'grid-cols-2 sm:grid-cols-3';
        return (
          <div className={`grid ${colClass} gap-3 px-2 md:px-4 mb-5`}>
            {items.map((s, i) => {
              const shown = resolveTokens(s.value, live);
              const status = liveStatusProps(s.label, shown);
              return (
                <div key={i} className="cvx-panel rounded-xl p-3 text-center">
                  <p className="text-[10px] uppercase tracking-widest cvx-faint">{resolveTokens(s.label, live)}</p>
                  <p className="text-lg font-bold cvx-title" {...(status || {})}>{shown}</p>
                </div>
              );
            })}
          </div>
        );
      },
    },
    AnimatedCounter: {
      label: 'Animated Counter (live)',
      fields: {
        label: { type: 'text' },
        value: { type: 'text', label: 'Value (supports {{tokens}})' },
        suffix: { type: 'text', label: 'Suffix (e.g. KAS)' },
        decimals: { type: 'select', options: [{ label: '0', value: '0' }, { label: '2', value: '2' }] },
        color: colorField('Number color'),
      },
      defaultProps: { label: 'Total value locked', value: '{{total_locked}}', suffix: 'KAS', decimals: '0', color: '#49EACB' },
      render: ({ label, value, suffix, decimals, color, puck }) => <CounterBlock label={label} value={value} suffix={suffix} decimals={decimals} color={color} live={puck?.metadata?.live || {}} />,
    },
    OddsBar: {
      label: 'Split Bar (live)',
      fields: {
        labelA: { type: 'text', label: 'Outcome A label' },
        valueA: { type: 'text', label: 'A pool/weight (supports {{tokens}})' },
        colorA: colorField('A color'),
        labelB: { type: 'text', label: 'Outcome B label' },
        valueB: { type: 'text', label: 'B pool/weight (supports {{tokens}})' },
        colorB: colorField('B color'),
        showOdds: { type: 'radio', options: [{ label: 'Show payout x', value: 'yes' }, { label: 'Hide', value: 'no' }] },
        // Optional override only. The render body carries the literal default, because
        // blk() ships template props verbatim without merging defaultProps and every page
        // already published has no emptyText key, so relying on the default here would
        // render the empty state as blank text on exactly those pages.
        emptyText: { type: 'text', label: 'Text when there is no two-sided pool' },
      },
      defaultProps: { labelA: 'YES', valueA: '{{pool_yes}}', colorA: '#49EACB', labelB: 'NO', valueB: '{{pool_no}}', colorB: '#F472B6', showOdds: 'yes', emptyText: '' },
      render: ({ labelA, valueA, colorA, labelB, valueB, colorB, showOdds, emptyText, puck }) => {
        const live = puck?.metadata?.live || {};
        const cA = SAFE_COLOR(colorA, '#49EACB');
        const cB = SAFE_COLOR(colorB, '#F472B6');
        const a = toNum(valueA, live);
        const b = toNum(valueB, live);
        const total = a + b;
        // ── NO TWO-SIDED SPLIT MEANS SAY SO, NOT 50/50 ──
        // Both liveData producers set pool_yes / pool_no to the EMPTY STRING whenever the
        // record carries no real split (hasSides requires poolA + poolB > 0), and
        // toNum('') is 0. The old fallback was `pctA = total > 0 ?... : 50`, so a timelock,
        // an escrow, a vesting vault, and every market before its first stake all painted a
        // half-and-half bar reading "YES 50%" / "50% NO" over "pool 0". A visitor reads that
        // as a real, evenly matched market. Every other live block in this file has a proper
        // empty state (ActivityFeed, Leaderboard, PoolChart, Countdown); this one fabricated
        // data instead. Keep the panel, replace the fabricated body.
        if (!(total > 0)) {
          return (
            <div className="cvx-panel mx-2 md:mx-4 mb-5 rounded-2xl p-4">
              <p className="text-[12px] cvx-muted leading-relaxed">
                {resolveTokens(emptyText, live) || 'No two-sided pool on this covenant yet. This bar fills in once both sides hold funds.'}
              </p>
            </div>
          );
        }
        const pctA = Math.round((a / total) * 100);
        const pctB = 100 - pctA;
        const lo = live.odds && typeof live.odds === 'object' ? live.odds : null;
        const oddsNet = lo && lo.basis === 'net-after-fee-rebate';
        const oddsA = lo && Number(lo.yes) > 0 ? Number(lo.yes) : (a > 0 ? (total / a) : 0);
        const oddsB = lo && Number(lo.no) > 0 ? Number(lo.no) : (b > 0 ? (total / b) : 0);
        const oddsWord = oddsNet ? 'payout' : 'before fees';
        return (
          <div className="cvx-panel mx-2 md:mx-4 mb-5 rounded-2xl p-4">
            <div className="flex items-center justify-between mb-2 text-sm font-bold">
              <span style={{ color: cA }}>{resolveTokens(labelA, live)} {pctA}%</span>
              <span style={{ color: cB }}>{pctB}% {resolveTokens(labelB, live)}</span>
            </div>
            <div className="cvx-track h-4 w-full rounded-full overflow-hidden flex">
              <div className="h-full transition-all duration-500" style={{ width: `${pctA}%`, background: cA }} />
              <div className="h-full transition-all duration-500" style={{ width: `${pctB}%`, background: cB }} />
            </div>
            {showOdds === 'yes' && (
              <div className="flex items-center justify-between mt-2 text-[11px] font-mono cvx-muted">
                <span>{oddsA > 0 ? `${oddsA.toFixed(2)}x` : '-'} {oddsWord}</span>
                <span>pool {total.toLocaleString()}</span>
                <span>{oddsB > 0 ? `${oddsB.toFixed(2)}x` : '-'} {oddsWord}</span>
              </div>
            )}
          </div>
        );
      },
    },
    OddsHighlightCard: {
      label: 'Highlight Card (live)',
      fields: {
        outcomeName: { type: 'text' },
        multiplier: { type: 'text', label: 'Payout x (supports {{tokens}})' },
        poolSize: { type: 'text', label: 'Pool (supports {{tokens}})' },
        isWinner: { type: 'radio', options: [{ label: 'Winner', value: 'yes' }, { label: 'Normal', value: 'no' }] },
        accentColor: colorField('Accent color'),
      },
      defaultProps: { outcomeName: 'YES', multiplier: '{{odds_yes}}', poolSize: '{{pool_yes}}', isWinner: 'no', accentColor: '#49EACB' },
      render: ({ outcomeName, multiplier, poolSize, isWinner, accentColor, puck }) => {
        const live = puck?.metadata?.live || {};
        const ac = SAFE_COLOR(accentColor);
        const win = isWinner === 'yes';
        const mult = resolveTokens(multiplier, live);
        return (
          <Card key={win ? 'w' : 'n'} accent={win ? ac : undefined} className="mx-2 md:mx-4 mb-5 p-6 md:p-7"
            style={win ? { boxShadow: `0 0 24px ${ac}40` } : undefined}>
            <div className="flex items-start justify-between mb-3">
              <span className="text-xs font-semibold uppercase tracking-widest cvx-muted">{resolveTokens(outcomeName, live)}</span>
              {win && <Trophy size={18} style={{ color: ac }} aria-hidden="true" />}
            </div>
            <div className="text-4xl md:text-5xl font-black leading-none" style={{ color: ac }}>{mult ? `${mult}x` : '-'}</div>
            <div className="mt-4 pt-4 border-t cvx-divider">
              <p className="text-[10px] uppercase tracking-widest cvx-faint mb-1">Pool</p>
              <p className="text-lg font-semibold cvx-title">{resolveTokens(poolSize, live)}</p>
            </div>
          </Card>
        );
      },
    },
    PoolMeter: {
      label: 'Progress Meter (live)',
      fields: {
        label: { type: 'text' },
        value: { type: 'text', label: 'Current (supports {{tokens}})' },
        max: { type: 'text', label: 'Target / max (supports {{tokens}})' },
        suffix: { type: 'text', label: 'Unit suffix' },
        color: colorField('Bar color'),
      },
      defaultProps: { label: 'Total value locked', value: '{{amount_kaspa}}', max: '1000', suffix: 'KAS', color: '#49EACB' },
      render: ({ label, value, max, suffix, color, puck }) => {
        const live = puck?.metadata?.live || {};
        const barColor = SAFE_COLOR(color);
        const v = toNum(value, live);
        const m = toNum(max, live);
        const pct = m > 0 ? Math.min(100, Math.round((v / m) * 100)) : 0;
        return (
          <div className="cvx-panel mx-2 md:mx-4 mb-5 rounded-2xl p-4">
            <div className="flex items-end justify-between mb-2">
              <p className="text-[10px] uppercase tracking-widest cvx-faint">{resolveTokens(label, live)}</p>
              <p className="text-lg font-black cvx-title">{v.toLocaleString()} <span className="text-xs font-medium cvx-muted">{suffix}</span></p>
            </div>
            <div className="cvx-track h-2.5 w-full rounded-full overflow-hidden">
              <div className="h-full rounded-full transition-all duration-500" style={{ width: `${pct}%`, background: barColor }} />
            </div>
            {m > 0 && <p className="text-[10px] cvx-faint mt-1 text-right">{pct}% of {m.toLocaleString()} {suffix}</p>}
          </div>
        );
      },
    },
    ActivityFeed: {
      label: 'Activity Feed (live)',
      fields: {
        title: { type: 'text' },
        emptyText: { type: 'text', label: 'Shown when no activity yet' },
        maxRows: { type: 'select', label: 'Rows', options: [{ label: '3', value: '3' }, { label: '5', value: '5' }, { label: '8', value: '8' }] },
        accentColor: colorField('Accent color'),
      },
      defaultProps: { title: 'Live activity', emptyText: 'No on-chain actions yet. Be the first to interact.', maxRows: '5', accentColor: '#49EACB' },
      render: ({ title, emptyText, maxRows, accentColor, puck }) => {
        const live = puck?.metadata?.live || {};
        const ac = SAFE_COLOR(accentColor);
        // Honest by construction: rows come ONLY from server-derived live.actions
        // (the indexed on-chain action log). No row is ever fabricated. While the
        // live feed is still loading (live.loading), show skeleton rows.
        const src = Array.isArray(live.actions) ? live.actions : [];
        const rows = src.slice(-(parseInt(maxRows, 10) || 5)).reverse();
        const loading = !!live.loading && rows.length === 0;
        const count = historyCount(live.historyState, src.length);
        const fmtAmt = (a) => {
          const n = activityAmount(a);
          return n != null && n !== 0 ? `${n.toLocaleString(undefined,{maximumFractionDigits:8})} KAS` : '';
        };
        return (
          <div className="cvx-panel mx-2 md:mx-4 mb-5 rounded-2xl overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b cvx-divider">
              <div className="flex items-center gap-2">
                
                <span className="text-[11px] font-bold uppercase tracking-[0.18em] cvx-body">{resolveTokens(title, live)}</span>
              </div>
              {!loading && live.historyState !== 'unavailable' && (
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full border cvx-divider cvx-muted">{count.toLocaleString()} indexed</span>
              )}
            </div>
            {live.historyState === 'partial' && <p className="px-4 pt-3 text-xs cvx-muted">{historyNotice(live.historyState)}</p>}
            {live.historyState === 'unavailable' ? (
              <p className="px-4 py-7 text-center text-xs cvx-muted">{historyNotice(live.historyState)}</p>
            ) : loading ? (
              <div className="p-4">{skeletonRows(parseInt(maxRows, 10) || 5)}</div>
            ) : rows.length === 0 ? (
              <div className="px-4 py-7 text-center text-xs cvx-faint">{resolveTokens(emptyText, live)}</div>
            ) : (
              <ul className="divide-y cvx-divider">
                {rows.map((r, i) => {
                  const label = resolveTokens(String(r.label || r.type || r.action || 'Action'), live);
                  const who = r.address ? String(r.address).slice(0, 10) : (r.from ? String(r.from).slice(0, 10) : '');
                  const amt = fmtAmt(r.amount ?? r.amount_kaspa);
                  const when = r.timestamp ? new Date(Number(r.timestamp) * 1000).toLocaleDateString() : (r.daa_score ? `DAA ${Number(r.daa_score).toLocaleString()}` : '');
                  return (
                    <li key={i} className="flex items-center gap-3 px-4 py-2.5">
                      <span className="w-7 h-7 rounded-xl shrink-0 flex items-center justify-center text-[11px] font-bold" style={{ background: `${ac}1f`, color: ac }}>{(label[0] || '?').toUpperCase()}</span>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold cvx-title truncate">{label}{who && <span className="font-mono cvx-faint font-normal">, {who}…</span>}</p>
                        {when && <p className="text-[10px] cvx-faint">{when}</p>}
                      </div>
                      {amt && <span className="text-xs font-mono font-bold shrink-0" style={{ color: ac }}>{amt}</span>}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        );
      },
    },
    Leaderboard: {
      label: 'Leaderboard (live)',
      fields: {
        title: { type: 'text' },
        rankBy: { type: 'select', label: 'Rank by', options: [{ label: 'Largest amount', value: 'amount' }, { label: 'Most recent', value: 'recent' }] },
        maxRows: { type: 'select', label: 'Rows', options: [{ label: '3', value: '3' }, { label: '5', value: '5' }, { label: '10', value: '10' }] },
        emptyText: { type: 'text', label: 'Shown when no activity yet' },
        accentColor: colorField('Accent color'),
      },
      defaultProps: { title: 'Largest amounts', rankBy: 'amount', maxRows: '5', emptyText: 'No amounts on this record yet. The board fills as participants join.', accentColor: '#E8AF34' },
      render: ({ title, rankBy, maxRows, emptyText, accentColor, puck }) => {
        const live = puck?.metadata?.live || {};
        const ac = SAFE_COLOR(accentColor, '#E8AF34');
        const src = Array.isArray(live.actions) ? live.actions : [];
        const loading = !!live.loading && src.length === 0;
        const staked = src.filter((r) => activityAmount(r.amount_kaspa) > 0);
        const ranked = (rankBy === 'recent'
          ? [...staked].sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0))
          : [...staked].sort((a, b) => (Number(b.amount_kaspa) || 0) - (Number(a.amount_kaspa) || 0))
        ).slice(0, parseInt(maxRows, 10) || 5);
        const top = ranked.length ? Number(ranked[0].amount_kaspa) || 0 : 0;
        const medal = ['#E8AF34', '#C0C0C0', '#CD7F32'];
        return (
          <div className="cvx-panel mx-2 md:mx-4 mb-5 rounded-2xl overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b cvx-divider">
              <span className="text-[11px] font-bold uppercase tracking-[0.18em] cvx-body">{resolveTokens(title, live)}</span>
              {!loading && live.historyState !== 'unavailable' && (
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full border cvx-divider cvx-muted">{staked.length.toLocaleString()} with amounts</span>
              )}
            </div>
            {live.historyState === 'partial' && <p className="px-4 pt-3 text-xs cvx-muted">{historyNotice(live.historyState)}</p>}
            {live.historyState === 'unavailable' ? (
              <p className="px-4 py-7 text-center text-xs cvx-muted">{historyNotice(live.historyState)}</p>
            ) : loading ? (
              <div className="p-4">{skeletonRows(parseInt(maxRows, 10) || 5)}</div>
            ) : ranked.length === 0 ? (
              <div className="px-4 py-7 text-center text-xs cvx-faint">{resolveTokens(emptyText, live)}</div>
            ) : (
              <ul className="divide-y cvx-divider">
                {ranked.map((r, i) => {
                  const who = r.address ? `${String(r.address).slice(0, 12)}…` : (resolveTokens(String(r.label || 'Action'), live));
                  const amt = activityAmount(r.amount_kaspa);
                  const pct = top > 0 ? Math.max(6, Math.round((amt / top) * 100)) : 0;
                  const rc = medal[i] || 'rgba(148,163,184,0.6)';
                  return (
                    <li key={i} className="px-4 py-2.5">
                      <div className="flex items-center gap-3">
                        <span className="w-6 h-6 rounded-xl shrink-0 flex items-center justify-center text-[11px] font-black" style={{ background: `${rc}22`, color: rc }}>{i + 1}</span>
                        <span className="min-w-0 flex-1 text-xs font-semibold cvx-title font-mono truncate">{who}</span>
                        <span className="text-xs font-mono font-bold shrink-0" style={{ color: ac }}>{amt.toLocaleString(undefined,{maximumFractionDigits:8})} KAS</span>
                      </div>
                      <div className="cvx-track mt-1.5 ml-9 h-1 rounded-full overflow-hidden">
                        <div className="h-full rounded-full transition-all duration-500" style={{ width: `${pct}%`, background: ac }} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        );
      },
    },
    PoolChart: {
      label: 'Pool Chart (live)',
      fields: {
        title: { type: 'text' },
        emptyText: { type: 'text', label: 'Shown when no pool history yet' },
        color: colorField('Line color'),
      },
      defaultProps: { title: 'Pool activity', emptyText: 'No locked history on this record yet. The curve builds when coins are recorded.', color: '#49EACB' },
      render: ({ title, emptyText, color, puck }) => {
        const live = puck?.metadata?.live || {};
        const c = SAFE_COLOR(color, '#49EACB');
        const src = (Array.isArray(live.actions) ? live.actions : [])
          .filter((a) => activityAmount(a.amount_kaspa) > 0 && Number(a.timestamp) > 0)
          .map((a) => ({ t: Number(a.timestamp), v: activityAmount(a.amount_kaspa) }))
          .sort((a, b) => a.t - b.t);
        let run = 0;
        const pts = src.map((p) => { run += p.v; return run; });
        const total = activityAmount(live.pool_total ?? live.amount_kaspa);
        const notice = historyNotice(live.historyState || (live.loading ? 'loading' : 'ready'));
        const W = 100, H = 32;
        const hasCurve = pts.length >= 2;
        const max = hasCurve ? Math.max(...pts) : 0;
        const path = hasCurve
          ? pts.map((v, i) => `${(i / (pts.length - 1)) * W},${H - (max > 0 ? (v / max) * (H - 2) : 0) - 1}`).join(' ')
          : '';
        const gid = `poolFill-${c.replace(/[^a-zA-Z0-9]/g, '')}`;
        return (
          <div className="cvx-panel mx-2 md:mx-4 mb-5 rounded-2xl p-4">
            <div className="flex items-end justify-between mb-3">
              <span className="text-[11px] font-bold uppercase tracking-[0.18em] cvx-body">{resolveTokens(title, live)}</span>
              <span className="text-lg font-black cvx-title leading-none">{total == null ? 'Unavailable' : <>{total.toLocaleString(undefined,{maximumFractionDigits:8})} <span className="text-xs font-medium cvx-muted">KAS</span></>}</span>
            </div>
            {notice ? (
              <p className="py-6 text-center text-xs cvx-muted">{notice}</p>
            ) : !hasCurve ? (
              <div className="py-6 text-center text-xs cvx-faint">{resolveTokens(emptyText, live)}</div>
            ) : (
              <figure>
              <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="w-full h-14" role="img" aria-label="Cumulative positive activity amounts">
                <defs>
                  <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={c} stopOpacity="0.28" />
                    <stop offset="100%" stopColor={c} stopOpacity="0" />
                  </linearGradient>
                </defs>
                <polygon points={`0,${H} ${path} ${W},${H}`} fill={`url(#${gid})`} />
                <polyline points={path} fill="none" stroke={c} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
              </svg>
              <figcaption className="pt-2 text-xs cvx-muted">The line adds positive indexed amounts. The balance above comes from the current lock.</figcaption>
              </figure>
            )}
          </div>
        );
      },
    },
    Countdown: {
      label: 'Countdown',
      fields: {
        title: { type: 'text' },
        targetDate: { type: 'text', label: 'Target date/time (ISO or {{kickoff}} / {{settle_at}})' },
        endedText: { type: 'text', label: 'Shown after the target' },
        accentColor: colorField('Accent color'),
      },
      defaultProps: { title: 'Closes in', targetDate: '{{kickoff}}', endedText: 'This window has closed.', accentColor: '#E8AF34' },
      render: ({ title, targetDate, endedText, accentColor, puck }) => <CountdownBlock title={title} targetDate={targetDate} endedText={endedText} accentColor={accentColor} live={puck?.metadata?.live || {}} />,
    },
    StakeCTA: {
      label: 'Action Button',
      fields: {
        label: { type: 'text' },
        helper: { type: 'text' },
        action: { type: 'select', label: 'On click', options: [
          { label: 'Open interact panel', value: 'interact' },
          { label: 'Choose an outcome in Interact', value: 'outcome' },
          { label: 'Add KAS to this covenant', value: 'deposit' },
          { label: 'Redeem or recover', value: 'spend' },
          { label: 'Name the witness', value: 'script_witness' },
        ] },
        outcome: { type: 'radio', label: 'Outcome', options: [{ label: 'YES', value: 'yes' }, { label: 'NO', value: 'no' }] },
        amount: { type: 'text', label: 'Suggested amount (KAS)' },
        variant: { type: 'select', label: 'Style', options: [{ label: 'Kaspa', value: 'kaspa' }, { label: 'Gold', value: 'gold' }, { label: 'Glass', value: 'glass' }] },
      },
      defaultProps: { label: 'Review this lock', helper: 'Opens the interact panel. The wallet signs. See the enforcement badge on this page. A compiled script does not fund.', action: 'interact', outcome: 'yes', amount: '', variant: 'kaspa' },
      render: ({ label, helper, action, outcome, amount, variant, puck }) => {
        const live = puck?.metadata?.live || {};
        const fire = resolveLiveCta(action, outcome, live);
        return (
          <div className="cvx-lock-bar">
            <Button variant={variant || 'kaspa'} size="xl" shimmer onClick={ctaClick(fire.action, fire.outcome, amount, live)}>
              {resolveTokens(label, live)}
            </Button>
            {helper && <p className="text-[11px] cvx-faint mt-2">{resolveTokens(helper, live)}</p>}
          </div>
        );
      },
    },
    OpcodeActionBar: {
      label: 'Script actions (opcode-driven)',
      fields: {
        heading: { type: 'text', label: 'Heading' },
        emptyText: { type: 'textarea', label: 'Copy when no opcode tool exists' },
      },
      defaultProps: {
        heading: 'What this lock can do',
        emptyText: 'No spend button is offered because no supporting opcode was found on the redeem script.',
      },
      render: ({ heading, emptyText, puck }) => {
        const live = puck?.metadata?.live || {};
        const tools = Array.isArray(live.opcodeKit?.tools) ? live.opcodeKit.tools : [];
        const coverage = live.opcodeKit?.coverage;
        return (
          <div className="cvx-lock-bar">
            <p className="text-[11px] uppercase tracking-[0.14em] font-semibold cvx-muted mb-1">On this page</p>
            <p className="text-[17px] font-semibold tracking-tight cvx-title mb-4">{resolveTokens(heading, live)}</p>
            {tools.length === 0 ? (
              <p className="text-[13px] cvx-body leading-relaxed">{resolveTokens(emptyText, live)}</p>
            ) : (
              <div className="flex flex-col gap-5">
                {tools.map((t) => {
                  const intent = opcodeSpendClick(t);
                  const closed = pageSpendClosedReason(t.id);
                  return (
                    <div key={t.id || t.label} className="min-w-0" data-opcode-tool={t.id || ''}>
                      {closed ? (
                        <p className="text-[15px] font-semibold cvx-title">{t.label}</p>
                      ) : (
                        <Button
                          variant="kaspa"
                          shimmer
                          className="w-full sm:w-auto"
                          data-opcode-action={intent?.action || ''}
                          onClick={intent ? ctaClick(intent.action, intent.outcome, '', live) : undefined}
                        >
                          {t.label}
                        </Button>
                      )}
                      <p className="mt-2 text-[13px] leading-relaxed cvx-body">{closed || t.helper}</p>
                    </div>
                  );
                })}
                <StudioLogicStage
                  heading="Opcodes in this lock"
                  lede="The spend above is the action. Each opcode in the redeem script is named here. A green control opens your wallet. Every other opcode does not move the coin."
                  groups={opcodeBoardItems(
                    Array.isArray(live.opcodeKit?.opcodes) ? live.opcodeKit.opcodes : [],
                    tools,
                    (intent) => ctaClick(intent.action, intent.outcome, '', live),
                  )}
                />
              </div>
            )}
            {coverage ? (
              <p className="mt-3 text-[11px] leading-relaxed cvx-muted">
                {coverage.wiredButtons} spend {coverage.wiredButtons === 1 ? 'button' : 'buttons'} from this script.
                {Array.isArray(coverage.unwired) && coverage.unwired.length > 0
                  ? ` ${coverage.unwired.length} opcode${coverage.unwired.length === 1 ? '' : 's'} in this script ${coverage.unwired.length === 1 ? 'has' : 'have'} no unique button.`
                  : tools.length ? ' Every named opcode in this script is part of a button.' : ''}
              </p>
            ) : null}
          </div>
        );
      },
    },
    FeeNotice: {
      label: 'Fee Transparency',
      fields: { feeText: { type: 'textarea', label: 'Fee breakdown text' } },
      defaultProps: { feeText: 'The fee is the one this covenant records. Read that figure on this page before you lock KAS. A transaction fee can also come out of the pool.' },
      render: ({ feeText, puck }) => (
        <div className="cvx-fee mx-2 md:mx-4 mb-5 rounded-xl p-4">
          <p className="text-[10px] uppercase tracking-widest cvx-fee-label mb-1 font-bold">Fees, in plain words</p>
          <p className="text-xs cvx-fee-body leading-relaxed">{resolveTokens(feeText, puck?.metadata?.live || {})}</p>
        </div>
      ),
    },
    GoldenGrid: {
      label: 'Golden Grid (layout)',
      fields: {
        ratio: {
          type: 'select',
          label: 'Column proportion',
          options: [
            { label: 'Golden - left wider (1.618 : 1)', value: 'golden' },
            { label: 'Golden - right wider (1 : 1.618)', value: 'reverse' },
            { label: 'Even halves (1 : 1)', value: 'even' },
          ],
        },
        valign: { type: 'radio', label: 'Vertical align', options: [{ label: 'Top', value: 'start' }, { label: 'Center', value: 'center' }] },
      },
      defaultProps: { ratio: 'golden', valign: 'start' },
      // Two drop zones laid out on the golden ratio (phi = 1.618). Creators drop
      // ANY catalog blocks into the left/right columns, so a published covenant
      // site composes on the exact same golden grid the main Covex app uses.
      // Mobile-first: the columns stack below md, then the phi proportion applies.
      render: ({ ratio, valign, puck }) => {
        const Inner = puck?.renderDropZone || (() => null);
        const variant = ratio === 'reverse' ? 'cvx-golden-reverse' : ratio === 'even' ? 'cvx-golden-even' : '';
        const center = valign === 'center' ? 'cvx-golden-center' : '';
        return (
          <div className={`cvx-golden ${variant} ${center} px-2 md:px-4 mb-5`}>
            <div className="min-w-0"><Inner zone="left" /></div>
            <div className="min-w-0"><Inner zone="right" /></div>
          </div>
        );
      },
    },
    TwoColumns: {
      label: 'Two Columns',
      fields: { left: { type: 'textarea' }, right: { type: 'textarea' } },
      defaultProps: { left: 'Left column text', right: 'Right column text' },
      render: ({ left, right, puck }) => {
        const live = puck?.metadata?.live || {};
        return (
          <div className="grid sm:grid-cols-2 gap-4 px-4 mb-4">
            <p className="text-sm cvx-body leading-relaxed whitespace-pre-wrap">{resolveTokens(left, live)}</p>
            <p className="text-sm cvx-body leading-relaxed whitespace-pre-wrap">{resolveTokens(right, live)}</p>
          </div>
        );
      },
    },
    Spacer: {
      label: 'Spacer',
      fields: { size: { type: 'select', options: [{ label: 'Small', value: 'sm' }, { label: 'Medium', value: 'md' }, { label: 'Large', value: 'lg' }] } },
      defaultProps: { size: 'md' },
      render: ({ size }) => <div className={size === 'lg' ? 'h-16' : size === 'sm' ? 'h-4' : 'h-8'} />,
    },
    Divider: {
      label: 'Divider',
      fields: {},
      defaultProps: {},
      render: () => <hr className="cvx-divider mx-4 my-4" />,
    },
    UnknownBlock: {
      label: 'Unknown block',
      fields: { name: { type: 'text' } },
      defaultProps: { name: 'block' },
      render: ({ name }) => (
        <div className="cvx-block px-4 py-6 text-sm cvx-body" data-studio-block="unknown">
          This page named a block this Studio no longer ships ({String(name || 'block')}). The lock is unchanged.
        </div>
      ),
    },
    ...extraStudioComponents({ ctaClick, resolveTokens, Button, isHttpsLink }),
    ...studioToolComponents(),
  },
};

export default puckConfig;
