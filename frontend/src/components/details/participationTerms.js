// These are clues in the published entries, never a promise that a specific
// output may be spent. Eligibility is checked against the actual transaction.
export function participationTerms(details) {
  const contracts = details?.contracts || [];
  const entries = contracts.flatMap(c => c.entries);
  const unreadable = !contracts.length || contracts.some(c => !c.source.trim() || !c.entries.length);
  // A creator may also name unrelated entries noRefund or refundDisabled.
  const namedRefund = entries.some(e => typeof e.name === 'string' && e.name.toLowerCase() === 'refund');
  const refund = unreadable
    ? 'Source unavailable or incomplete. A refund route cannot be verified.'
    : namedRefund
      ? 'A published entry is named “refund”. Its name alone does not establish a right to a refund. Check the signer, deadline and destination.'
      : 'No refund branch identified by the exact entry name “refund”. Check the code for other paths before relying on a refund.';
  const count = details?.attesters?.length || 0;
  const external = count
    ? `This event declares ${count} signed data source${count === 1 ? '' : 's'}. Settlement may depend on the signer responding.`
    : contracts.some(c => c.resolution) || entries.some(e => /oracle|attest|referee/i.test(e.who + ' ' + e.name))
      ? 'Settlement may require an external result. Check the signer and timing in Details.'
      : 'External dependencies have not been independently ruled out.';
  return { refund, external };
}
