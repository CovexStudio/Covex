// Display only. The table default is an opening option, never evidence of
// the rate selected on an existing game. Vault-linked tables reuse owner_pk
// for the vault hash, not a signing key (chess_tables::prepare_open).
function rate(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value))) return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 5000 ? n : null;
}

function identifier(value) {
  const bytes = Array.isArray(value) ? value : value?.bytes;
  if (Array.isArray(bytes) && bytes.length === 32
      && bytes.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
    value = bytes.map(n => n.toString(16).padStart(2, '0')).join('');
  }
  if (typeof value !== 'string') return '';
  const hex = value.replace(/^0x/i, '').toLowerCase();
  return /^[a-f0-9]{64}$/.test(hex) && !/^0+$/.test(hex) ? hex : '';
}

export function chessGameFee(row, table) {
  const unavailable = { bps: null, recipient: '', vault: false };
  const fields = row?.state?.fields ?? row?.state;
  const rates = [fields?.fee_bps, row?.fee_bps].filter(v => v != null).map(rate);
  const [bps] = rates;
  if (bps == null || rates.some(n => n !== bps)) return unavailable;
  const amount = { ...unavailable, bps };
  if (!table || !identifier(table.template_hash)) return amount;
  if (row?.template_hash && identifier(row.template_hash) !== identifier(table.template_hash)) return unavailable;
  const recipients = [fields?.owner_pk, row?.fee_owner_pk, row?.owner_pk].filter(v => v != null).map(identifier);
  const [recipient] = recipients;
  if (table.fee?.fixed_bps != null && rate(table.fee.fixed_bps) !== bps) return unavailable;
  if (table.fee?.listing != null) {
    const listing = table.fee.listing;
    if (rate(listing.fee_bps) !== bps || !recipient || identifier(listing.vault_hash_hex) !== recipient
        || recipients.some(v => v !== recipient)) return unavailable;
    return bps ? { bps, recipient, vault: true } : amount;
  }
  if (!bps || !table.fee || !recipient || recipients.some(v => v !== recipient)) return amount;
  return { bps, recipient, vault: false };
}
