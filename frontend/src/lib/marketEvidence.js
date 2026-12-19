// The server keeps historical workflow flags for old clients. Explicit
// restrictions and chain observations take precedence when showing actions.
export function rosterIsClosed(row) {
  return row?.roster_funding_closed === true || row?.capability_code === 'parimutuel_recovery_only'
    || row?.recovery_only === true;
}

export function evidenceMismatch(row) {
  const event = row?.event ?? row;
  for (const status of [row?.attestor_status, event?.attestor_status]) {
    if (status === 'quarantined') return 'attestation_quarantined';
    if (status === 'invalid') return 'attestation_invalid';
  }
  if (row?.ticket_chain_status_verified === false || event?.ticket_chain_status === 'unverified') {
    return 'recovery_status_unverified';
  }
  return '';
}

export function hasSettlementReceipt(row) {
  const event = row?.event ?? row;
  const tx = row?.settle_tx_id ?? event?.settle_tx_id;
  return event?.settlement_state === 'settled_on_chain'
    && event?.ticket_chain_status === 'verified'
    && (!row?.state || row.state === 'settled')
    && !evidenceMismatch(row)
    && typeof tx === 'string' && /^[a-f0-9]{64}$/i.test(tx) && !/^0+$/.test(tx);
}

export const UNVERIFIED_SETTLEMENT = 'Settlement recorded, confirmation unavailable';
