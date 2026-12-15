import EventChrome from '../components/EventChrome.jsx';
import GreenWord from '../components/GreenWord.jsx';

const PAGE_TITLE = 'Checkers is not offered';

// This route used to forward to a spent single-key lock and call that a match.
// There is no board, no seat, and no payout behind this address.
export default function Checkers() {
  return (
    <div className="mx-auto max-w-3xl px-5 py-16 sm:px-8">
      <p className="mb-4 text-[11px] font-bold uppercase tracking-[0.22em] text-kaspa-green">Checkers</p>
      <h1 className="h-display text-white light:text-slate-900"><GreenWord text={PAGE_TITLE} /></h1>
      <p className="lede mt-5 max-w-2xl">
        This address does not open a board, assign a side, or pay a winner. A previous link sent people to a spent single-key lock. That lock is not a checkers match.
      </p>
      <EventChrome
        indexedOnly
        emptyCoin
        covenant={{
          name: 'Checkers',
          network: 'mainnet',
          description: 'This page does not open a board, assign a side, or pay a winner. There is no checkers covenant to spend.',
        }}
      />
    </div>
  );
}
