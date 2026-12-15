import {
  Clock,
  Hourglass,
  ShieldAlert,
} from '../lib/routeIcons.js';
import {
  readTierStatus,
  formatValiditySpan,
  formatUtcInstant,
  formatRemainingSpan,
  TIER_STATE_ACTIVE,
  TIER_STATE_LAPSED,
  TIER_STATE_FREE,
  TIER_STATE_UNAVAILABLE,
} from '../lib/paidStatus.js';

// TierStatusNotice
// ────────────────
// The single rendering of what /api/paid-status just said about this wallet. It is the
// answer to the one question the product could not answer before: is my tier running,
// did it end, or did the server simply fail to tell us.
//
// THREE STATES, THREE DIFFERENT SCREENS. This is the load-bearing property, and
// __tests__/tierValidityDisclosure.test.jsx pins it:
//
//   active       names the tier, the exact instant it ends, and how long is left.
//   lapsed       names WHICH tier ended and WHEN, and says what that costs and what it
//                does not cost.
//   unavailable  says the read failed. It never prints a tier verdict of any kind,
//                because the backend explicitly did not compute one. Rendering an
//                outage as a downgrade is the specific harm this component exists to
//                stop, so the unavailable copy contains no lapse wording, no expiry
//                wording, and no free-tier wording at all.
//   free         names the plan as Free, with one short line that building is free.
//                Distinct from lapsed, which had a paid tier.
//   unknown      renders nothing. Nothing has been asked, so there is nothing to say.
//
// WHAT LAPSING COSTS, stated exactly as the shipped backend behaves. Placement and the
// paid Explorer placement stops. A deployment credit that was already paid for
// is NOT revoked: /api/auth-session mints its deploy token from the any-age read on
// purpose, so a lapsed wallet with an unused credit still gets its deployment. Covenants
// already on chain are unaffected and stay claimable from the owner's own wallet, with
// or without Covex. Do not widen this copy beyond those facts.
//
// THE WINDOW LENGTH IS NEVER WRITTEN HERE. It is rendered from `validity_secs` off the
// same response. When that number is missing, the wording drops to the shape of the
// promise and states no figure, because a figure with no source is exactly the kind of
// claim this repository refuses to ship.
//
// Renders in both dark (default) and light (`light:` variants) mode. Hyphens only, never
// an em dash or en dash (strict byte gate).

const TONES = {
  active: {
    wrap: 'border-kaspa-green/30 bg-[#0e1513] light:border-emerald-300 light:bg-emerald-50',
    icon: 'text-kaspa-green light:text-[#14B8A6]',
  },
  lapsed: {
    wrap: 'border-amber-500/35 bg-[#15110c] light:border-amber-300 light:bg-amber-50',
    icon: 'text-amber-400 light:text-amber-700',
  },
  neutral: {
    wrap: 'border-white/12 bg-[#10131a] light:border-slate-200 light:bg-white',
    icon: 'text-gray-300 light:text-slate-500',
  },
  outage: {
    wrap: 'border-sky-500/30 bg-[#0d1318] light:border-sky-300 light:bg-sky-50',
    icon: 'text-sky-300 light:text-sky-700',
  },
};

// One payment, no recurring charge: the sentence every state shares. Nothing on Covex
// auto-charges and no payment instrument is stored, so this is never a subscription.
// What is bounded is the benefit window, not the payment.
function payOnceLine(span) {
  return span
    ? `You pay once for ${span}. Nothing renews and no payment method is stored.`
    : 'You pay once. Nothing renews and no payment method is stored.';
}

function paidPeriodLine(span) {
  return span
    ? `One payment, ${span}. Nothing renews.`
    : 'One payment. Nothing renews.';
}

export default function TierStatusNotice({ status = null, className = '' }) {
  const view = readTierStatus(status);
  if (view.state === 'unknown') return null;

  const span = formatValiditySpan(view.validitySecs);
  const instant = formatUtcInstant(view.expiresAtIso);
  const remaining = formatRemainingSpan(view.expiresInSecs);

  let tone = TONES.neutral;
  let Icon = null;
  let heading = '';
  const lines = [];

  if (view.state === TIER_STATE_ACTIVE) {
    tone = TONES.active;
    Icon = Clock;
    heading = `Your ${view.tier || 'paid'} tier is active`;
    lines.push(
      instant
        ? `Placement runs until ${instant}${remaining ? ` (${remaining})` : ''}.`
        : 'Placement is running.'
    );
    lines.push(payOnceLine(span));
  } else if (view.state === TIER_STATE_LAPSED) {
    tone = TONES.lapsed;
    Icon = Hourglass;
    heading = `Your ${view.lapsedTier || 'paid'} tier has lapsed`;
    lines.push(
      instant
        ? `It ended on ${instant}.`
        : 'It has ended.'
    );
    lines.push(
      'Nothing else was taken away. A deployment credit you already paid for is not revoked by a lapse, every covenant you deployed stays on chain and stays claimable from your own wallet, and what you can build never depended on a tier.'
    );
    lines.push(
      span
        ? `Pay again to start another ${span}.`
        : 'Pay again to start another period.'
    );
  } else if (view.state === TIER_STATE_FREE) {
    tone = TONES.neutral;
    Icon = null;
    heading = 'Free';
    lines.push('Building, deploying and claiming are free.');
    lines.push(paidPeriodLine(span));
  } else if (view.state === TIER_STATE_UNAVAILABLE) {
    tone = TONES.outage;
    Icon = ShieldAlert;
    heading = 'Tier status could not be read';
    lines.push(
      'The tier service did not answer. This is on our side and says nothing about your tier or payments.'
    );
    lines.push('Reload the page or try again shortly.');
    if (view.error) lines.push(`Reason reported: ${view.error}`);
  }

  const isFree = view.state === TIER_STATE_FREE;

  return (
    <div
      role="status"
      data-tier-state={view.state}
      className={`relative isolate flex w-fit max-w-full items-start gap-3 rounded-2xl border px-4 py-3.5 ${tone.wrap} ${className}`}
    >
      {Icon ? <Icon size={16} className={`shrink-0 mt-0.5 ${tone.icon}`} aria-hidden="true" /> : null}
      <div className="min-w-0 space-y-1">
        <p
          className={
            isFree
              ? 'text-[11px] font-bold uppercase tracking-[0.18em] text-kaspa-green light:text-teal-700 leading-none'
              : 'text-sm font-semibold text-white light:text-slate-900 leading-snug'
          }
        >
          {heading}
        </p>
        {lines.map((line, i) => (
          <p
            key={line}
            className={
              isFree && i === 1
                ? 'text-[13px] text-[#8b919a] light:text-slate-500 leading-relaxed'
                : 'text-[13px] text-[#c5cad3] light:text-slate-600 leading-relaxed'
            }
          >
            {line}
          </p>
        ))}
      </div>
    </div>
  );
}
