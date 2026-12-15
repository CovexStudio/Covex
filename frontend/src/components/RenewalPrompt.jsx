import { useState } from 'react';
import { RefreshCw } from '../lib/routeIcons.js';
import { formatUtcInstant } from '../lib/paidStatus.js';
import { renewalPromptEnabled } from '../lib/renewalPrompt/flag.js';
import { renewalDisclosure, withheldReason } from '../lib/renewalPrompt/disclosure.js';
import { MAINNET_TREASURY_ADDRESS } from '../config/treasury.js';

// RenewalPrompt
// -------------
// The question, and only the question: your window is ending, or has ended; do you want
// to pay for another one? The person answers it in their own wallet. Nothing here can
// charge anyone, no payment method is stored, and the button below opens the SAME payment
// sheet a first payment opens, where the wallet signs or does not.
//
// FIVE THINGS THIS COMPONENT REFUSES TO DO, and __tests__/renewalPrompt.test.jsx pins each:
//
//   1. Render when the build turned it off. The flag defaults ON (lib/renewalPrompt/flag.js);
//      only '0' or 'false' turn it off.
//   2. Render unless the backend said `prompt: "due"`. Not-due, unknown, or a body from an
//      older backend with no renewal object all render nothing. The fail-closed direction is
//      silence, which costs the customer a reminder and never a charge.
//   3. Offer the control before the disclosure is complete. The amount (KAS, and EUR when
//      served), the period, the destination address, what happens at expiry and how to turn
//      the prompt off are all rendered ABOVE the button, and the button is not rendered at all
//      while any sourced element is missing (lib/renewalPrompt/disclosure.js decides; this file
//      only renders its answer). Signing is unreachable without the disclosure.
//   4. Say, anywhere, that anything renews by itself. Every sentence names the person's own
//      action or denies the automatic version. scripts/check-no-automatic-charge-claims.mjs
//      reads this file and would refuse the build otherwise.
//   5. Write the setting without a wallet signature. "Don't ask again" goes through the same
//      challenge-and-sign path every per-address write uses; the button is not shown unless a
//      signer is available, and it never pretends to have succeeded.
//
// No price and no window length is written here: both are rendered from the responses that
// carry them, and the address comes from the committed treasury file. Hyphens only, never an
// em dash or en dash (strict byte gate).

export default function RenewalPrompt({
  status = null,
  // The served tier object for the tier the prompt is about, straight off /api/tiers
  // ({ price_kas, price_eur, ... }), or null when that read has not landed or failed.
  quote = null,
  onRenew = null,
  onDisable = null,
  className = '',
}) {
  const [disabling, setDisabling] = useState(false);
  const [disableError, setDisableError] = useState(null);

  if (!renewalPromptEnabled()) return null;
  const d = renewalDisclosure({
    status,
    quote,
    treasuryAddress: MAINNET_TREASURY_ADDRESS,
    canDisable: typeof onDisable === 'function',
  });
  if (!d.due) return null;

  const tier = d.tier || 'paid';
  const instant = formatUtcInstant(d.endsAtIso);
  const lapsed = status?.status === 'lapsed';
  const canPay = d.complete && typeof onRenew === 'function';

  const heading = lapsed
    ? `Your ${tier} tier has ended. Pay again?`
    : `Your ${tier} tier is ending soon. Pay again?`;

  const windowLine = lapsed
    ? instant
      ? `It ended on ${instant}.`
      : 'It has ended.'
    : instant
      ? `It ends on ${instant}.`
      : 'It ends soon.';

  const howLine = d.period
    ? `Opens the payment sheet for another ${d.period}. Nothing is charged unless you sign. Nothing renews by itself.`
    : 'Opens the payment sheet. Nothing is charged unless you sign. Nothing renews by itself.';

  const handleDisable = async () => {
    if (!onDisable || disabling) return;
    setDisabling(true);
    setDisableError(null);
    try {
      const ok = await onDisable();
      if (!ok) setDisableError('Not saved. Try again or ignore this.');
    } catch (e) {
      setDisableError(e?.message || 'Not saved. Try again or ignore this.');
    } finally {
      setDisabling(false);
    }
  };

  const label = 'text-[11px] uppercase tracking-wide text-gray-400 light:text-slate-500';
  const value = 'text-xs text-gray-200 light:text-slate-700 leading-relaxed';

  return (
    <div
      role="status"
      data-renewal-prompt="due"
      data-renewal-complete={d.complete ? 'yes' : 'no'}
      className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-3 border-kaspa-green/25 bg-kaspa-green/[0.05] light:border-emerald-300 light:bg-emerald-50 ${className}`}
    >
      <RefreshCw size={16} className="shrink-0 mt-0.5 text-kaspa-green light:text-[#14B8A6]" aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-xs sm:text-sm font-semibold text-white light:text-slate-900 leading-snug">{heading}</p>
        <p className="text-xs text-gray-300 light:text-slate-600 leading-relaxed">{windowLine}</p>

        {/* THE DISCLOSURE. Every line here is stated before the control below can exist, and
            each is rendered from its source: the prices off /api/tiers, the period off
            /api/paid-status, the address off the committed treasury file. A line that cannot
            be sourced says so, and the control is withheld. */}
        <dl data-testid="renewal-disclosure" className="space-y-1.5 rounded-lg bg-black/20 light:bg-white/70 px-3 py-2.5">
          <div>
            <dt className={label}>Tier</dt>
            <dd data-testid="renewal-disclosure-tier" className={value}>{tier}</dd>
          </div>
          <div>
            <dt className={label}>Amount</dt>
            <dd data-testid="renewal-disclosure-amount" className={`${value} font-semibold tabular-nums`}>{d.amountText}</dd>
          </div>
          <div>
            <dt className={label}>Period</dt>
            <dd data-testid="renewal-disclosure-period" className={value}>
              {d.period ? `${d.period} from the payment` : 'Period unavailable'}
            </dd>
          </div>
          <div>
            <dt className={label}>Paid to</dt>
            <dd data-testid="renewal-disclosure-address" className={`${value} font-mono break-all`}>
              {d.address || 'Address unavailable'}
            </dd>
          </div>
          <div>
            <dt className={label}>At the end</dt>
            <dd data-testid="renewal-disclosure-expiry" className={value}>{d.expiryText}</dd>
          </div>
          <div>
            <dt className={label}>This prompt</dt>
            <dd data-testid="renewal-disclosure-optout" className={value}>{d.optOutText}</dd>
          </div>
        </dl>

        <p className="text-xs text-gray-300 light:text-slate-600 leading-relaxed">{howLine}</p>
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          {canPay && (
            <button
              type="button"
              data-testid="renewal-pay"
              onClick={() => onRenew(d.tier)}
              className="btn-kaspa-primary rounded-lg bg-[#49EACB] px-3 py-1.5 text-xs font-semibold text-black hover:bg-[#3cd8b6]"
            >
              Pay again for {tier}
            </button>
          )}
          {onDisable && (
            <button
              type="button"
              data-testid="renewal-disable"
              onClick={handleDisable}
              disabled={disabling}
              className="rounded-lg border border-white/15 px-3 py-1.5 text-xs text-gray-300 hover:text-white disabled:opacity-60 light:border-slate-300 light:text-slate-600"
            >
              {disabling ? 'Signing...' : "Don't ask again"}
            </button>
          )}
        </div>
        {!d.complete && (
          <p data-testid="renewal-withheld" className="text-xs text-amber-300 light:text-amber-700 leading-relaxed">
            {withheldReason(d.missing)}
          </p>
        )}
        {disableError && (
          <p data-testid="renewal-disable-error" className="text-xs text-amber-300 light:text-amber-700 leading-relaxed">{disableError}</p>
        )}
      </div>
    </div>
  );
}
