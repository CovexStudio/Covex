// This local lesson has no wallet, network, proof or settlement interface.
export const reviewers = Object.freeze(['Mira', 'Leo', 'Kai']);

export function evaluateGrant(votes, processed) {
  const members = new Set(votes.filter(vote => reviewers.includes(vote)));
  const count = members.size;
  const accepted = !processed && count >= 2;
  const before = processed ? 250 : 0;
  const reserved = before + (accepted ? 250 : 0);
  return {
    count, accepted, before, reserved, available: 1000 - reserved,
    outcome: processed ? 'Replay blocked' : accepted ? 'Approved locally' : 'Approval pending',
    note: processed ? 'Grant 042 already has a reservation.' : accepted ? '250 fictional credits reserved.' :
      count ? 'One more reviewer must approve.' : 'Two reviewers must approve.',
  };
}
