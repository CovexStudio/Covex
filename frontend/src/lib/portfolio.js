import { displayBalanceKas, fundingState } from './covenantFunding.js';

export function portfolioRows(body, address, offset) {
  if (!body || body.error || !Array.isArray(body.covenants) ||
      (body.address != null && body.address !== address) || (offset && body.offset !== offset) ||
      body.covenants.some(x => !x || typeof x.tx_id !== 'string' || !x.tx_id))
    throw new Error('Address data unavailable');
  return body;
}

export function checkedAmount(row) {
  const state = fundingState(row);
  if (state === 'empty') return '0';
  if (state !== 'funded' || !['string','number'].includes(typeof row.current_balance_kas)) return null;
  const amount = displayBalanceKas(row);
  if (!(amount >= 1e-8)) return null;
  // Preserve up to all eight KAS decimal places. Never derive wallet totals from indexer figures.
  const value = Number.isFinite(row.current_balance_kas) ? amount : row.current_balance_kas;
  if (typeof value === 'string' && !/^\d+(?:\.\d{1,8})?$/.test(value)) return null;
  return new Intl.NumberFormat(undefined, {maximumFractionDigits:8}).format(value);
}

export function matchPortfolio(rows, search, state) {
  const term = search.trim().toLowerCase();
  return rows.filter(row => {
    const status = checkedAmount(row) === null ? 'unverified' : fundingState(row);
    return (!state || status === state) && (!term || [row.name,row.covenant_type,row.description,
      row.category,row.tx_id,row.address].some(field => String(field || '').toLowerCase().includes(term)));
  });
}
