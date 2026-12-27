import { transactionIdFor } from '../wallet/core/broadcast.js';
import { checkMovePlan } from './chessContinuation.js';
import { coinBody } from './chessTable.js';
import { estimateSpendFee } from './gamePlay.js';

// Kaspa's transaction ID excludes the witnesses. The projected output can
// price a future unsigned worker, but it never serves as evidence of a coin.
export async function moveFees(plan, request, prepareApply) {
  const tx = JSON.parse(request.txJsonString);
  const fee = estimateSpendFee(plan, { extraInputs:1 });
  const input = tx.inputs.reduce((n, i) => n + BigInt(i.utxo.amount), 0n);
  const output = tx.outputs.reduce((n, o) => n + BigInt(o.value), 0n);
  if (input - output !== BigInt(fee)) throw new Error('The move fee changed. Review the board again.');
  const id = transactionIdFor({transaction:{
    ...tx,
    inputs:tx.inputs.map(i => ({previousOutpoint:{transactionId:i.transactionId,index:i.index},sequence:i.sequence})),
    outputs:tx.outputs.map(o => ({
      amount:o.value, covenant:o.covenant,
      scriptPublicKey:{version:Number.parseInt(o.scriptPublicKey.slice(0,4),16),scriptPublicKey:o.scriptPublicKey.slice(4)},
    })),
  }});
  const member = plan.successor?.member;
  if (!member || (member === 'router' ? plan.next != null :
    plan.next?.step !== 'prepare-apply' || plan.next.member !== member)) {
    throw new Error('The next board step could not be verified. Refresh before continuing.');
  }
  if (member === 'router') return { id, fee, nextFee:null };
  const out = plan.outputs[0];
  const projected = { covenant_id:out.covenant.covenant_id, current_coin:{
    tx_id:id, index:0, value_sompi:out.value_sompi, address:out.address, redeem_hex:out.redeem_hex,
  }};
  const body = coinBody(projected);
  const worker = await prepareApply(body);
  checkMovePlan(projected, worker, 'apply', body);
  if (!worker.successor?.member) throw new Error('Refresh the worker fee estimate before continuing.');
  return { id, fee, nextFee:estimateSpendFee(worker, { extraInputs:1 }), more:worker.successor.member !== 'router' };
}
