import TierStatusNotice from './TierStatusNotice.jsx';
import { readTierStatus, formatValiditySpan } from '../lib/paidStatus.js';
import { quoteRateWords } from '../lib/tierQuote.js';

// One source of truth for the product rule shared by Pricing and Terminal.
// Building stays free. A paid tier changes Explorer placement only.
// Mainnet deployment scope and recovery limits must stay explicit here.
const PRODUCT_RULES = [
  {
    number: '01',
    label: 'Build',
    title: 'Every tool is free.',
    body: 'Write and compile SilverScript, test it, build the event interface in Studio, publish it and lock any amount of KAS. None of it needs a paid tier. You pay only the Kaspa network fee on each transaction.',
  },
  {
    number: '02',
    label: 'Placement',
    title: 'A tier changes the order on Explore, nothing else.',
    body: 'Explore lists MAX first, then PRO, then Builder, then Free. Within each tier, more locked KAS ranks higher. Paying never changes a covenant, its rules, its Details or what the wallet will sign.',
  },
  {
    number: '03',
    label: 'Events',
    title: 'Covex takes no part in the outcome.',
    body: 'Each covenant settles by its own rules and Covex never decides an outcome. If an event takes a fee, its creator wrote it into the covenant, and Details shows how much and who gets it.',
  },
  {
    number: '04',
    label: 'Listing',
    title: 'Live events only.',
    body: 'An event stays on Explore while its covenant holds KAS, on every tier. When the covenant is spent, the event leaves Explore, and any time left on a tier stays with your address.',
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
          Every tier gets the same tools.
        </h2>
      </header>

      <div className="grid lg:grid-cols-[minmax(0,1.55fr)_minmax(280px,0.75fr)]">
        <ol className="px-5 sm:px-8">
          {PRODUCT_RULES.map((rule) => (
            <li
              key={rule.number}
              className="grid grid-cols-1 gap-2 py-6 sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:items-baseline sm:gap-x-8"
            >
              <div className="min-w-0">
                <span className="block break-words text-[11px] font-bold uppercase tracking-[0.16em] text-[#49EACB]">{rule.label}</span>
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-bold tracking-tight text-white light:text-slate-950">{rule.title}</h3>
                <p className="mt-2 break-words text-sm leading-relaxed text-gray-300 light:text-slate-600">{rule.body}</p>
              </div>
            </li>
          ))}
        </ol>

        <aside className="border-t border-white/[0.08] bg-white/[0.025] px-5 py-7 sm:px-8 sm:py-8 lg:border-l lg:border-t-0 light:border-slate-200 light:bg-slate-50/80">
          <h3 className="text-xl font-black tracking-tight text-white light:text-slate-950">Paid placement</h3>

          <div className="mt-4 space-y-4 text-xs leading-relaxed text-gray-300 light:text-slate-600">
            <p>
              <span className="font-semibold text-white light:text-slate-900">Placement period. </span>
              {span
                ? `Paid placement runs for ${span} from the payment that grants it, then lapses.`
                : 'Paid placement runs for a stated validity period from the payment that grants it, then lapses.'}
            </p>
            <p>
              One payment buys one period. No payment method is stored and nothing renews or charges on its own. When it ends, your events stay live on Free, earlier deployment credits stay valid and every Studio tool still works.
            </p>
            <p>
              Placement goes to the address you type when you pay, and any Kaspa wallet can pay for it.
            </p>
            {rateWords && (
              <p data-price-currency="EUR">
                <span className="font-semibold text-white light:text-slate-900">EUR and KAS. </span>
                {rateWords}
              </p>
            )}
          </div>
        </aside>
      </div>

      {paidStatus && (
        <div className="border-t border-white/[0.08] px-5 py-5 sm:px-8 light:border-slate-200">
          <TierStatusNotice status={paidStatus} />
        </div>
      )}
    </section>
  );
}
