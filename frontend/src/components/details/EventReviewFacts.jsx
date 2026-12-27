import { useMemo } from 'react';
import { buildEventDetails } from '../../lib/platform/eventDetails.js';
import { kasText } from '../../lib/platform/kindView.js';

// These are clues in the published entries, never a promise that a specific
// output may be spent. Eligibility is checked against the actual transaction.
export function participationTerms(details) {
  const contracts = details?.contracts || [];
  const entries = contracts.flatMap(c => c.entries);
  const unreadable = !contracts.length || contracts.some(c => !c.source.trim() || !c.entries.length);
  const refunds = entries.filter(e => /refund/i.test(e.name));
  const refund = unreadable
    ? 'Source unavailable or incomplete. A refund route cannot be verified.'
    : refunds.length
      ? 'A refund entry is named in the published rules. Check its signer, deadline and destination before relying on it.'
      : 'No refund branch identified in the published entry names. Do not rely on a refund.';
  const count = details?.attesters?.length || 0;
  const external = count
    ? `This event declares ${count} signed data source${count === 1 ? '' : 's'}. Settlement may depend on the signer responding.`
    : contracts.some(c => c.resolution) || entries.some(e => /oracle|attest|referee/i.test(e.who + ' ' + e.name))
      ? 'Settlement may require an external result. Check the signer and timing in Details.'
      : 'External dependencies have not been independently ruled out.';
  return { refund, external };
}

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
