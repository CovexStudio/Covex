import TierStatusNotice from './TierStatusNotice.jsx';
import { readTierStatus, formatValiditySpan } from '../lib/paidStatus.js';
import { quoteRateWords } from '../lib/tierQuote.js';

const PRODUCT_RULES = [
  {
    key: 'storage',
    label: 'Reusable storage',
    title: 'Space returns automatically when an event settles and leaves Covex.',
    body: 'Each plan sets one shared storage pool per wallet (1 MB equals 1,000,000 bytes). Only each active event\'s live event page version, cover, and custom card count; old versions and local drafts use zero quota, and identical files count once per wallet. Space returns automatically once an event finishes, holds 0 KAS with settlement confirmed, and is off Covex. Merely hiding an event or letting a plan expire does not free space.',
  },
  {
    key: 'expiry',
    label: 'Expiry and continuity',
    title: 'Existing live events stay online if a paid plan ends.',
    body: 'Paid plans renew manually, with no automatic billing. If your plan ends while your wallet holds more than 5 MB, your existing live events stay online and participants can always play, claim, and settle. New publishes and growing uploads pause until you renew or bring usage under your limit; shrinking edits on existing events remain allowed.',
  },
  {
    key: 'tools',
    label: 'Studio tools',
    title: 'Every Studio tool stays free on every tier.',
    body: 'Compile, test, and fund any covenant in Build, then design and publish its interface in Studio on any plan. Paid tiers add reusable storage and Explore placement only, never a game type, contract type, or Studio tool.',
  },
  {
    key: 'placement',
    label: 'Explore order',
    title: 'Tier first, then verified locked KAS.',
    body: 'Explore lists MAX first, then PRO, then Builder, then Free. Within each tier, events holding more locked KAS rank higher. Paying never changes a covenant, its rules, its Details, or what the wallet will sign.',
  },
];

export default function TierTransparency({ paidStatus = null, validitySecs = null, tierQuote = null, className = '' }) {
  const span = formatValiditySpan(validitySecs ?? readTierStatus(paidStatus).validitySecs);
  const rateWords = quoteRateWords(tierQuote);

  return (
    <section
      aria-labelledby="tier-principles-title"
      className={`overflow-hidden rounded-[1.75rem] border border-white/[0.09] bg-[#0b0d12]/80 light:border-slate-200 light:bg-white light:shadow-[0_20px_70px_rgba(15,23,42,0.08)] ${className}`}
    >
      <header className="border-b border-white/[0.08] px-5 py-7 sm:px-8 sm:py-9 light:border-slate-200">
        <h2 id="tier-principles-title" className="max-w-3xl text-3xl font-black leading-[1.05] tracking-[-0.035em] text-white sm:text-4xl light:text-slate-950">
          How reusable storage and expiry work.
        </h2>
      </header>

      <div className="grid lg:grid-cols-[minmax(0,1.55fr)_minmax(280px,0.75fr)]">
        <div className="divide-y divide-white/[0.07] px-5 sm:px-8 light:divide-slate-200">
          {PRODUCT_RULES.map((rule) => (
            <div
              key={rule.key}
              className="grid grid-cols-1 gap-2 py-6 sm:grid-cols-[8.5rem_minmax(0,1fr)] sm:items-baseline sm:gap-x-8"
            >
              <div className="min-w-0">
                <span className="block break-words text-[11px] font-bold uppercase tracking-[0.16em] text-[#49EACB] light:text-teal-700">{rule.label}</span>
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-bold tracking-tight text-white light:text-slate-950">{rule.title}</h3>
                <p className="mt-2 break-words text-sm leading-relaxed text-gray-300 light:text-slate-600">{rule.body}</p>
              </div>
            </div>
          ))}
        </div>

        <aside className="border-t border-white/[0.08] bg-white/[0.025] px-5 py-7 sm:px-8 sm:py-8 lg:border-l lg:border-t-0 light:border-slate-200 light:bg-slate-50/80">
          <h3 className="text-xl font-black tracking-tight text-white light:text-slate-950">Plan terms</h3>
          <div className="mt-4 space-y-4 text-xs leading-relaxed text-gray-300 light:text-slate-600">
            <p>
              <span className="font-semibold text-white light:text-slate-900">Billing window. </span>
              {span
                ? `Paid plans run for ${span} from payment confirmation, then lapse. Manual renewal only.`
                : 'Paid plans run for a stated validity period from payment confirmation, then lapse. Manual renewal only.'}
            </p>
            <p>
              One payment buys one period. Paid storage replaces the 5 MB Free allowance during the active term, with no rollover. No payment method is stored and nothing charges automatically.
            </p>
            <p>
              Existing covenants and participant funds stay independent of your plan. Covex never takes a cut of event funds and never holds keys.
            </p>
            {rateWords && (
              <p className="text-[11px] text-gray-400 light:text-slate-500">{rateWords}</p>
            )}
            {paidStatus && <TierStatusNotice status={paidStatus} compact />}
          </div>
        </aside>
      </div>
    </section>
  );
}
