// Confirm a legacy game action against exact local output expectations
// and current node coins. The engine still checks the complete witness.
import { readChainTip } from './composer/nowDaa.js';
import { safeUint } from './exactUint.js';
import { availableSteps } from './eventSteps.js';
import { checkedChessDaa } from './chessContinuation.js';
import { hexToBytes, bytesToHex, p2shSpkHex, push } from './platform/codec.js';
import { p2shAddressOf } from './claim/claimModel.js';
import { requestJson } from './submitCovenantSpend.js';
import { pendingChain } from '../wallet/core/pendingChain.js';
import { invalidatedCoin, pendingCoin } from './redeemer/coinStatus.js';

const requireMatch = condition => {
  if (!condition) throw new Error('The event step does not match the current lock, receipt or payout. Refresh and review it again.');
};
const validId = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const sameState = (a,b) => a && b && Object.keys(a).length === Object.keys(b).length &&
  Object.keys(a).every(k => Object.hasOwn(b,k) && a[k] === b[k]);
const address = script => p2shAddressOf(script.slice(4,68));
const lock = redeem => p2shSpkHex(hexToBytes(redeem));
const scriptNumber = value => safeUint(value) !== null && safeUint(value) > 0;
const invalid = coin => invalidatedCoin(coin) || pendingCoin(coin);

function ticEligibility(st, entry, me, daa, block) {
  const phase = safeUint(st.phase);
  const own = validId(me);
  const waiting = phase === 0;
  const playing = phase === 1 && [1,2].includes(st.turn);
  const active = st.turn === 1 ? st.x_pk : st.o_pk;
  const reached = lockTime => scriptNumber(lockTime) && daa >= Number(lockTime);
  switch (entry) {
    case 'cancel': return waiting && own && me === st.x_pk;
    case 'refund': return waiting && reached(st.join_deadline);
    case 'move':
    case 'resign': return playing && own && me === active;
    case 'timeout': return playing && reached(st.play_deadline);
    case 'claim': return phase === 2 && [1,2,3].includes(st.winner);
    case 'forfeit': return phase === 4 && st.commit != null && daa - block >= 6000;
    case 'reveal': return phase === 4 && st.commit != null;
    default: return false;
  }
}

// A proof binds both the event and any companion receipt to their original
// outpoints. Reorganization to a different block requires a fresh review.
export async function eventActionProof(kind, row, body, plan, options = {}) {
  const { signal, fetchImpl, xonly } = options;
  const coin = row?.current_coin;
  const entry = body?.entry;
  const tic = kind === 'tic_match';
  const base = { ...coin, redeem_hex:row.redeem_hex };
  const expected = body.receipt ? [base,body.receipt] : [base];
  const next = body.next_state;
  const payouts = body.outputs || [];
  const cid = row.covenant_id;
  requireMatch(validId(cid) && coin && !invalid(coin) && (!row.kind || kind === row.kind) &&
    body.covenant_id === cid && body.redeem_hex === row.redeem_hex && body.coin_tx_id === coin.tx_id &&
    body.coin_index === coin.index && body.coin_value_sompi === Number(coin.value_sompi) &&
    plan?.success === true && plan.signed === false && plan.broadcast === false && plan.submit === false &&
    plan.tx_version === 1 && plan.kind === kind && plan.entry === entry &&
    plan.lock_time === (body.lock_time ?? 0) && sameState(plan.current_state,row.state) &&
    Array.isArray(plan.inputs) && plan.inputs.length === expected.length &&
    Array.isArray(plan.outputs) && plan.outputs.length === payouts.length + (next ? 1 : 0));
  if (next) {
    const out = plan.outputs[0];
    requireMatch(sameState(plan.successor?.state,{...row.state,...next}) &&
      out?.value_sompi === body.successor_value_sompi && scriptNumber(out.value_sompi) &&
      out.covenant?.authorizing_input === 0 && out.covenant.covenant_id === cid &&
      out.redeem_hex === plan.successor.redeem_hex && out.script_public_key_hex === lock(out.redeem_hex) &&
      out.address === address(out.script_public_key_hex));
  } else requireMatch(plan.successor == null);
  payouts.forEach((want,i) => {
    const got = plan.outputs[i + (next ? 1 : 0)];
    requireMatch(got?.value_sompi === want.value_sompi && scriptNumber(want.value_sompi) &&
      got.script_public_key_hex === want.script_public_key_hex && got.covenant == null);
  });
  const points = expected.map((c,i) => {
    const input = plan.inputs[i];
    const script = lock(c.redeem_hex);
    const addr = address(script);
    requireMatch(!invalid(c) && validId(c.tx_id) && Number.isInteger(c.index) && c.index >= 0 && c.index <= 0xffffffff &&
      (i !== 0 || coin.address === addr) && !invalid(input) && !invalid(input?.utxo) &&
      input?.previous_outpoint?.transaction_id === c.tx_id && input.previous_outpoint.index === c.index &&
      input.value_sompi === Number(c.value_sompi) && scriptNumber(c.value_sompi) && input.redeem_hex === c.redeem_hex &&
      (!Object.hasOwn(input,'covenant_id') || input.covenant_id === cid) &&
      input.sequence === (tic && entry === 'forfeit' ? 6000 : 0) &&
      Number.isInteger(input.compute_budget) && input.compute_budget > 0 && input.compute_budget <= 65535 &&
      input.signature_script_hex === input.witness_hex + bytesToHex(push(hexToBytes(c.redeem_hex))) &&
      Array.isArray(input.sig_slots));
    const signed = tic && ['move','resign','cancel'].includes(entry);
    if (signed) {
      const slot = input.sig_slots[0];
      requireMatch(input.sig_slots.length === 1 && slot?.kind === 'schnorr_sighash_all' &&
        slot.param === (entry === 'cancel' ? 'opener_sig' : 'player_sig') &&
        Number.isSafeInteger(slot.witness_offset) && slot.witness_offset > 0 &&
        input.witness_hex.slice(slot.witness_offset*2,slot.witness_offset*2+130) === '00'.repeat(65));
    } else requireMatch(input.sig_slots.length === 0);
    return { ...c, address:addr, transactionId:c.tx_id };
  });
  requireMatch(new Set(points.map(p => p.tx_id+':'+p.index)).size === points.length);
  const read = async () => {
    signal?.throwIfAborted();
    pendingChain.assertAvailable(points);
    const scores = await Promise.all(points.map(async c => {
      const result = await requestJson('/address/'+encodeURIComponent(c.address)+'/utxos',
        { headers:{accept:'application/json'},cache:'no-store' }, { fetchImpl,signal,timeoutMs:12000 });
      if (!result.ok) throw new Error('The event coin could not be checked. Refresh the board.');
      return checkedChessDaa(result.body, {covenant_id:cid,current_coin:c});
    }));
    const tip = await readChainTip('mainnet',{fetchImpl,signal});
    const now = Number(tip.daa);
    signal?.throwIfAborted();
    if (scores.some(score => score > now) || now < plan.lock_time ||
        !(tic ? ticEligibility(row.state,entry,xonly,now,scores[0]) : availableSteps(kind,row,now).includes(entry))) {
      throw new Error('This action is unavailable for the current player, game phase or chain time. Refresh the event.');
    }
    pendingChain.assertAvailable(points);
    return scores;
  };
  const scores = await read();
  return { score:scores[0], recheck:async () => {
    const fresh = await read();
    if (fresh.some((n,i) => n !== scores[i])) throw new Error('A coin changed blocks. Refresh and review the action again.');
  }};
}
