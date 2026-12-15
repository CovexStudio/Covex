// Descriptor names and the recovery satisfier's branch names are different vocabularies.
// Keep this table explicit: an unknown action must never select a default money path.
export const RECOVERY_ACTION_BRANCHES = Object.freeze({
  singlesig: { spend: 'claim' },
  hashlock: { reveal: 'claim' },
  timelock: { spend: 'claim' },
  rcsv: { spend: 'claim' },
  multisig: { spend: 'claim' },
  htlc: { claim: 'claim', refund: 'refund' },
  channel: { cooperative_close: 'close', refund: 'refund' },
  deadman: { owner: 'claim', heir: 'refund' },
  oracle_escrow: { player_a: 'revealA', player_b: 'revealB' },
  binary_oracle_select: { outcome_a: 'revealA', outcome_b: 'revealB', refund: 'refund' },
  oracle_escrow_refundable: { player_a: 'revealA', player_b: 'revealB', refund: 'refund' },
  oracle_enforced_refundable: { payout: 'claim', refund: 'refund' },
  keep: { refresh: 'claim' },
  whitelist: { pay: 'claim' },
  timedecay: { now: 'now', after: 'after' },
  conditional_pool: { claim: 'claim', concede: 'concede', refund: 'refund' },
  parimutuel_bid: { settle: 'settle', refund: 'refund' },
  winner_bound: { pay: 'pay' },
  escrow_bound: { pay_a: 'pay_a', pay_b: 'pay_b', refund: 'refund' },
});

// Same canonical vocabulary as covenantRedeemer, without importing the signer into cards.
export function recoveryKind(kind) {
  const base = String(kind || '').split(':')[0].toLowerCase();
  return base === 'relative_timelock' ? 'rcsv' : base;
}

/** True when this button action is a recovery branch key, so the page opens Recover
 * rather than a deposit. Unknown strings stay unsupported. */
export function isRecoveryAction(action) {
  if (typeof action !== 'string' || action.length === 0) return false;
  return Object.values(RECOVERY_ACTION_BRANCHES).some((row) => Object.hasOwn(row, action));
}

export function recoveryBranchForAction(kind, action) {
  const base = recoveryKind(kind);
  const branches = Object.hasOwn(RECOVERY_ACTION_BRANCHES, base) ? RECOVERY_ACTION_BRANCHES[base] : null;
  return branches && Object.hasOwn(branches, action) ? branches[action] : null;
}

export function recoveryIntentUrl(id, intent) {
  const kind = recoveryKind(intent?.kind);
  const branch = recoveryBranchForAction(kind, intent?.branch);
  if (!id || !branch || (intent.base_kind && recoveryKind(intent.base_kind) !== kind)) return null;
  return `/recover?${new URLSearchParams({ id, kind, branch })}`;
}

export function readRecoveryIntent(search) {
  const params = new URLSearchParams(search);
  if (!params.has('kind') && !params.has('branch')) return null;
  return {
    kind: params.get('kind') || '',
    branch: params.get('branch') || '',
    malformed: params.getAll('kind').length !== 1 || params.getAll('branch').length !== 1,
  };
}

export function validateRecoveryIntent(intent, kitKind, allowedBranches) {
  if (!intent) return { branch: null, error: null };
  const kind = recoveryKind(intent.kind);
  const allowed = Object.hasOwn(RECOVERY_ACTION_BRANCHES, kind) ? RECOVERY_ACTION_BRANCHES[kind] : null;
  if (intent.malformed || !kind || kind !== recoveryKind(kitKind)) {
    return { branch: null, error: 'The selected action does not match this recovery kit. Open the covenant again and choose its action.' };
  }
  if (!allowed || !Object.values(allowed).includes(intent.branch) || !allowedBranches.includes(intent.branch)) {
    return { branch: null, error: 'This recovery link names an unsupported branch. No default branch was selected.' };
  }
  return { branch: intent.branch, error: null };
}
