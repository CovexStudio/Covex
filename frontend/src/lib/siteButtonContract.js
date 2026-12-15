// Site buttons exist to operate the covenant. A click either opens Covex Wallet
// on that same gesture and spends, or it says why the path is closed.

import { isRecoveryAction, recoveryKind } from './recoveryIntent.js';

export function resolvePageButton({ kind, action, outcome } = {}) {
  const act = String(action || '').trim();
  const base = recoveryKind(kind);
  const side = String(outcome || '').toLowerCase();
  if (act === 'outcome' || (act === 'interact' && (side === 'yes' || side === 'no'))) {
    if (base === 'binary_oracle_select' || base === 'conditional_outcome') {
      return side === 'no' ? 'outcome_b' : 'outcome_a';
    }
  }
  return act || 'interact';
}

export function pageButtonOpensWallet(action) {
  const act = String(action || '');
  if (act === 'deposit' || act === 'stake') return true;
  return isRecoveryAction(act);
}
