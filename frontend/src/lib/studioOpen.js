// Ways into Studio for someone who arrives at /studio with nothing open:
// a pasted covenant id, or the covenants their connected wallet made.
// Read-only: GET requests to the public API, nothing is signed or sent.

/** A pasted id, link or outpoint becomes `<64 hex>:<index>` (index 0 when absent), else ''. */
export function parseCovenantRef(raw) {
  const s = String(raw || '').trim().toLowerCase();
  const m = s.match(/([0-9a-f]{64})(?::(\d{1,4}))?/);
  if (!m) return '';
  return `${m[1]}:${m[2] || '0'}`;
}

export function studioPathFor(ref) {
  const id = parseCovenantRef(ref);
  return id ? `/covenant/${id}/studio` : '';
}

/** Rows from GET /covenants?creator=... reduced to what the Studio list shows. */
export function creatorStudioRows(payload, limit = 50) {
  const rows = Array.isArray(payload?.covenants) ? payload.covenants : Array.isArray(payload) ? payload : [];
  const cap = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Number(limit) : 50;
  return rows
    .filter((r) => r && typeof r.tx_id === 'string' && /^[0-9a-f]{64}(:\d+)?$/i.test(r.tx_id))
    .filter((r) => r.funding_state !== 'spent')
    .filter((r) => Number(r.current_balance_kas ?? r.amount_kaspa ?? 0) > 0 || r.funding_state === 'funded')
    .slice(0, cap)
    .map((r) => ({
      id: r.tx_id.includes(':') ? r.tx_id : `${r.tx_id}:0`,
      amount: Number(r.current_balance_kas ?? r.amount_kaspa ?? 0),
      category: typeof r.category === 'string' ? r.category : '',
      hasPage: r.has_custom_ui === true,
      title: '',
    }));
}

export function shortCovenantId(id) {
  const s = String(id || '');
  const [tx, idx] = s.split(':');
  if (!tx || tx.length < 16) return s;
  return `${tx.slice(0, 8)}...${tx.slice(-4)}${idx ? `:${idx}` : ''}`;
}
