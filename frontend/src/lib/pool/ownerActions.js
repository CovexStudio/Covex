// Which button each owner presses on a two-outcome pool.
// The script still checks the amounts. This module does not broadcast.

import { sompiToKasText } from './spend.js';

export const PRESS_LINES = [
  'Shared pool. Up to eight positions. Each position is its own coin. Freeze the list, then press Send the missing coins. The wallet that sends can differ from the owner the script pays.',
  'Pay out with the published secret. Anyone who can read the secret presses it. The script checks the secret and every output. The resolving side does not press a second claim.',
  'The amount on a side that does not resolve is paid to the resolving side. It does not come back.',
  'Return pool. The extra is counted with the amount when that side resolves. When that side does not resolve, the same settlement pays the extra back to its owner. There is no second button for that extra.',
  'Extra-amount split. With the refund pool off, a failed extra pays the cushion, the operator, and the treasury at the split frozen with the list. That payment is inside the same settlement.',
  'Match. Two owners and two amounts, fixed when the match is opened. The same pay-out button pays the outputs.',
  'Balanced. The list freezes only when both sides have the same amount.',
  'Return position. After the deadline, if the coin is still locked, that owner presses Return position for their coin. Your wallet signs it. The script pays the coin back, minus the network fee.',
  'A later position is a new pool. This script does not hold an open crowd. Send the missing coins, Pay out with the published secret, and Return position are the buttons that move KAS.',
];

function sideName(outcomes, side) {
  const label = outcomes?.[side];
  return label ? String(label) : `side ${side}`;
}

function ownerPay(rows, position) {
  const found = (rows || []).find((row) => row?.role === 'owner' && row.position === position);
  return found ? sompiToKasText(found.amount) : '';
}

/**
 * One sentence per position. outputs is the pair of settlement output lists.
 * locked is a set of coin amount strings. This does not send KAS.
 */
export function positionPressLines({
  positions,
  outcomes,
  outputs,
  locked,
  viewer,
  refund = true,
} = {}) {
  const rows = Array.isArray(positions) ? positions : [];
  return rows.slice(0, 8).map((row, index) => {
    const owner = String(row?.owner || '').trim() || 'the named owner';
    const mine = viewer && owner === String(viewer).trim();
    const side = row?.side === 0 || row?.side === 1 ? row.side : 0;
    const other = 1 - side;
    const stake = String(row?.stake ?? '');
    const extra = String(row?.extra ?? '0');
    const coin = row?.amount != null ? String(row.amount) : '';
    const held = coin && locked?.has?.(coin) ? 'The coin is locked.' : 'The coin is not locked yet. Press Send the missing coins.';
    const yours = mine ? ' Your wallet is this owner.' : '';
    const win = outputs ? ownerPay(outputs[side], index) : '';
    const lose = outputs ? ownerPay(outputs[other], index) : '';
    const winSentence = win
      ? `If ${sideName(outcomes, side)} resolves, this position receives ${win} KAS in that settlement. Press Pay out with the published secret. Do not press a second claim.`
      : 'Freeze the list to show the amount this position receives. Then press Pay out with the published secret. Do not press a second claim.';
    const loseSentence = refund
      ? `If ${sideName(outcomes, side)} does not resolve, the amount is not paid back.${Number(extra) > 0 ? ` The extra of ${extra} KAS comes back to this owner in that same settlement.` : ' There is no extra to return.'}${lose ? ` The script pays ${lose} KAS on that path.` : ''}`
      : `If ${sideName(outcomes, side)} does not resolve, the amount is not paid back. A failed extra pays the split frozen with the list.${lose ? ` The script pays ${lose} KAS to this owner on that path.` : ''}`;
    return `Position ${index + 1}. ${owner}.${yours} ${sideName(outcomes, side)}. Amount ${stake} KAS. Extra ${extra} KAS. ${held} ${winSentence} ${loseSentence} After the deadline, if this coin is still locked, this owner presses Return position ${index + 1}.`;
  });
}
