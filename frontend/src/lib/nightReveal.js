// The Night Reveal is a funded binary_oracle_select on Kaspa. Open YES, Open NO,
// and Refund after the delay spend THIS coin. The tx id is filled after the
// mainnet fund lands.

export const NIGHT_REVEAL_TX = '41e94b872c9bab17aadc4f2c9abba248f123709144902c5c1da05014ab811737';
export const NIGHT_REVEAL_ADDRESS = 'kaspa:ppepc0003xcpsya9784wu8wdk95f0s2u4ekw7g9qtvktkfz4crvf2zyt2gexq';
export const NIGHT_REVEAL_DOOR = '/event-photos/night-reveal-door.jpg';

export function nightRevealTxId(value) {
  return String(value || '').split(':')[0].toLowerCase();
}

export function isNightRevealCovenant(covenant) {
  const pinned = nightRevealTxId(NIGHT_REVEAL_TX);
  if (!pinned || !/^[0-9a-f]{64}$/.test(pinned)) return false;
  return nightRevealTxId(covenant?.tx_id) === pinned;
}

export const NIGHT_REVEAL_ACTIONS = Object.freeze([
  {
    id: 'outcome_yes',
    label: 'Open YES',
    action: 'outcome_a',
    helper: 'Reveal the YES secret. The YES key signs. This same coin pays that key.',
  },
  {
    id: 'outcome_no',
    label: 'Open NO',
    action: 'outcome_b',
    helper: 'Reveal the NO secret. The NO key signs. This same coin pays that key.',
  },
  {
    id: 'outcome_refund',
    label: 'Return after the delay',
    action: 'refund',
    helper: 'If both secrets stay sealed, the refund key takes this coin back after the scripted delay.',
  },
]);
