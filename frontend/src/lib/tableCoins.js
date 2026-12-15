// "Other open coins" on /studio/manage: coins a wallet opened at a Covex table that nobody joined.
// Pure helpers: which coins are mine, the covenant ABI of a table, and the coin shape the spend planner reads.
import { contractOf } from './platform/covenantKit.js';

const low = (v) => String(v || '').trim().replace(/^0x/i, '').toLowerCase();

/** Unspent opening coins of the templates body that the given x-only key opened and nobody joined. */
export function openedByMe(body, xonly) {
  const me = low(xonly);
  const out = [];
  if (!/^[0-9a-f]{64}$/.test(me)) return out;
  for (const t of Array.isArray(body?.templates) ? body.templates : []) {
    if (t?.kind !== 'chess') continue;
    const list = Array.isArray(t.instances?.waiting) ? t.instances.waiting : [];
    for (const i of list) {
      const c = i?.current_coin;
      if (!c || c.unspent === false || !c.address || !c.redeem_hex || !c.tx_id) continue;
      if (low(i.opener_pk) !== me) continue;
      if (i.white_pk || i.black_pk) continue;
      out.push({ covenant_id: low(i.covenant_id), template_hash: low(t.template_hash), title: String(t.title || 'Chess table'), coin: c, deposit_sompi: Number(i.deposit_sompi || 0) });
    }
  }
  return out;
}

/** The ABI of the table's opening covenant (family.open of GET /chess/table/:hash). */
export function tableContract(open) {
  return contractOf({
    contract_name: open.contract || 'ChessOpen',
    entries: open.entries,
    state_fields: open.state_fields,
    state_offset: open.prefix_hex ? low(open.prefix_hex).length / 2 : 0,
    state_len: Number(open.state_len || 0),
  }, open.contract || 'ChessOpen');
}

export function openingCoin(row, utxo) {
  return {
    covenant_id: row.covenant_id,
    contract: 'ChessOpen',
    txid: low(row.coin.tx_id),
    index: Number(row.coin.index || 0),
    value: String(utxo?.utxoEntry?.amount ?? row.coin.value_sompi ?? 0),
    daa_score: String(utxo?.utxoEntry?.blockDaaScore ?? 0),
    redeem_hex: low(row.coin.redeem_hex),
  };
}
