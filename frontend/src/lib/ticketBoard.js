import { invalidatedCoin, pendingCoin } from './redeemer/coinStatus.js';
import { exactSompi } from './raffleFunding.js';

// A deposit to the same address is not proof of this board's state. Require
// one unambiguous exact outpoint and its P2SH. Never fill in missing fields.
export function boardCoin(rows, scriptHex, value, expected = '') {
  if (!Array.isArray(rows)) throw new Error('Board lookup unavailable.');
  const matches=[];
  for (const row of rows) {
    if (!row || invalidatedCoin(row) || row.covenantId || row.isCoinbase) continue;
    const txid=String(row.txid || '').toLowerCase();
    if (!/^[\da-f]{64}$/.test(txid) || (expected && (expected !== txid || row.index !== 0))) continue;
    if (!Number.isSafeInteger(row.index) || row.index < 0 || row.index > 0xffffffff) continue;
    if (row.scriptHex !== scriptHex) continue;
    try {
      if (exactSompi(row.amountSompi) !== value) continue;
    } catch { continue; }
    matches.push({ txid, index:row.index, scriptHex, amount:value,
      pending:pendingCoin(row) || !Number.isSafeInteger(row.daaScore) || row.daaScore <= 0 });
  }
  if (matches.length > 1) throw new Error('More than one coin matches this board. Check its transaction before spending.');
  return matches[0] || null;
}

// A draw publishes reveal witnesses on chain, but the wallet signs only
// ordinary fee coins. Never send the raw reveal stack to wallet review. The
// signed digest and fee still use the original inputs, outputs and lock time.
// The hall verifies fee signatures against the original plan before assembly.
export function drawFeeRequest(plan, walletTxJson) {
  if (plan.buyerIndexes.includes(0) || !plan.inputs[0]?.signatureScriptHex ||
      !/^aa20[a-f0-9]{64}87$/.test(plan.inputs[0].prevSpkHex)) throw new Error('Unexpected draw inputs.');
  return walletTxJson({ ...plan, inputs:plan.inputs.map((input,i) => i ? input : { ...input, signatureScriptHex:'' }) });
}

// A refresh must not turn a submitted payout into a new invitation to spend.
// This tab journal contains public outpoints only. It never grants approval,
// restores a confirmed status, or supplies a reveal or a signing identity.
const id = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const journalKey = (family,page,script) => [family,'settlement',page || 'local',script].join(':');
export function rememberSettlement(family,page,script,receipt,session=()=>globalThis.sessionStorage) {
  try {
    const { kind, previous } = receipt;
    if (!script || !id(receipt.id)) return;
    const store=session(), key=journalKey(family,page,script);
    if (kind==='next') {
      const row=JSON.parse(store.getItem(key));
      if (row && id(row.id)) store.setItem(key,JSON.stringify({ ...row,nextId:receipt.id }));
    } else if (['draw','refund'].includes(kind) && previous?.scriptHex===script) {
      store.setItem(key,JSON.stringify({ kind,id:receipt.id,previous:{ txid:previous.txid,index:previous.index } }));
    }
  } catch { /* the visible receipt still works with blocked storage */ }
}

export function priorSettlement(family,page,script,session=()=>globalThis.sessionStorage) {
  if (!script) return null;
  try {
    const value=JSON.parse(session().getItem(journalKey(family,page,script)));
    const prev=value?.previous;
    if (!id(value?.id) || !id(prev?.txid) || !['draw','refund'].includes(value.kind) ||
        !Number.isSafeInteger(prev.index) || prev.index<0 || prev.index>0xffffffff) return null;
    return { kind:value.kind,id:value.id,previous:{txid:prev.txid,index:prev.index},
      restored:true,nextId:id(value.nextId)?value.nextId:null };
  } catch { return null; }
}
