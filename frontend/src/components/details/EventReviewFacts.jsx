import { useMemo } from 'react';
import { buildEventDetails } from '../../lib/platform/eventDetails.js';
import { kasText } from '../../lib/platform/kindView.js';
import { participationTerms } from './participationTerms.js';

export default function EventReviewFacts({ project, summary }) {
  const { refund, external } = useMemo(() => {
    try { return participationTerms(buildEventDetails(project)); }
    catch { return participationTerms(null); }
  }, [project]);
  // Direct summaries already remove change. Co-sign summaries report the gross
  // wallet inputs, and classify all returns, including change, as wallet outputs.
  const back = summary.rows.filter(r => r.to === 'your wallet').reduce((n,r) => n + r.sompi, 0n);
  const debit = summary.fromWallet - back;
  return (
    <div className="ps-fine" data-covex-event-terms="1">
      {summary.fromWallet > 0n && <>
        <p>Wallet contribution {kasText(summary.fromWallet)}. Wallet fees are included.</p>
        <p>{debit < 0n ? 'Net wallet increase' : 'Net wallet debit'} {kasText(debit < 0n ? -debit : debit)}.</p>
        <p>Funds already locked in the event can also move. Check the inputs and payouts above.</p>
      </>}
      <p>{refund}</p>
      <p>{external}</p>
    </div>
  );
}
