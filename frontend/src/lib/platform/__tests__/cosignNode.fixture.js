import { hexToBytes, p2shSpkHex } from '../codec.js';
import { addressFromScriptHex } from '../../../wallet/core/txReview.js';

export function nodeRow(txid, index, script, amount, covenantId, daa = '5') {
  return {
    address:addressFromScriptHex(script), outpoint:{ transactionId:txid, index },
    utxoEntry:{ amount:String(amount), scriptPublicKey:{ version:0, scriptPublicKey:script },
      blockDaaScore:daa, isCoinbase:false, ...(covenantId ? { covenantId } : {}) },
  };
}

export function planRows(plan) {
  return plan.inputs.map(i => nodeRow(i.previous_outpoint.transaction_id, i.previous_outpoint.index,
    p2shSpkHex(hexToBytes(i.redeem_hex)), i.value_sompi, i.covenant_id, i.daa_score));
}

export function localCoins(rows, fallback) {
  return async (url, init) => {
    const path = new URL(url, 'https://test.invalid').pathname;
    const match = /\/address\/([^/]+)\/utxos$/.exec(path);
    if (!match && fallback) return fallback(url, init);
    if (!match) throw Error('Unexpected non-UTXO request in isolated test.');
    const address = decodeURIComponent(match[1]);
    return Response.json(rows.filter(r => r.address === address));
  };
}
