// Rebuild the payout from the confirmed router. A server description or
// winning label by itself never establishes the beneficiaries.
import { bytesToHex, encodeState, hexToBytes, p2shSpkHex, push } from './platform/codec.js';
import { p2shAddressOf } from './claim/claimModel.js';
import { estimateSpendFee, FEE_SOMPI_PER_GRAM, relayMass, p2pkScript } from './gamePlay.js';
import { MAX_STORAGE_MASS, storageMass } from './storageMass.js';
import { invalidatedCoin, pendingCoin } from './redeemer/coinStatus.js';
import { ROUTER_FIELDS } from './chessSeatTimeout.js';

export const PAYOUT_FEE = 4_000_000;
const ok = condition => { if (!condition) throw new Error('The payout does not match this game. Refresh the board and check the amounts again.'); };
const key = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s) && s !== '0'.repeat(64);
const pushed = h => bytesToHex(push(hexToBytes(h)));

export function chessPayout(row, plan, info) {
  const c = row?.current_coin, f = row?.state?.fields, m = info?.family?.mux;
  const { family, table } = info || {};
  ok(info?.success === true && key(row?.template_hash) && table?.template_hash === row.template_hash &&
    family?.template_hash === row.template_hash && key(m?.template_hash) && m.template_hash === table.mux_template &&
    m.contract === 'ChessMux' && row.state?.member === 'router' && row.status === 'ended' &&
    key(f?.white_player) && key(f.black_player) && f.black_player !== f.white_player &&
    row.white_pk === f.white_player && row.black_pk === f.black_player &&
    key(row.covenant_id) && c?.unspent === true && !invalidatedCoin(c) && !pendingCoin(c) &&
    Number.isSafeInteger(c.value_sompi) && c.value_sompi > 0 && Number.isInteger(f.fee_bps) &&
    f.fee_bps >= 0 && f.fee_bps <= 5000 && [1,2,3].includes(f.status));
  const result = ['','white','black','draw'][f.status];
  const state = {...f, mux_template:m.template_hash, route_templates:family.route_templates_hex};
  ok(m.state_fields?.length === ROUTER_FIELDS.length && ROUTER_FIELDS.every(([name,len],i) => {
    const field = m.state_fields[i];
    return field.name === name && field.type?.kind === (len ? 'fixed_bytes' : 'int') && field.type.len === len &&
      (len ? typeof state[name] === 'string' && state[name].length === len*2 : Number.isSafeInteger(state[name]));
  }));
  const redeem = fields => m.prefix_hex + bytesToHex(encodeState(m.state_fields,fields)) + m.suffix_hex;
  const lock = h => p2shSpkHex(hexToBytes(h));
  const address = h => p2shAddressOf(lock(h).slice(4,68));
  const tag = m.entries?.payout?.dispatch_tag;
  ok(tag === 'd4f67d9f' && c.redeem_hex === redeem(state) && c.address === address(c.redeem_hex));
  const witness = pushed(m.prefix_hex) + pushed(m.suffix_hex) + pushed(tag);
  const input = plan?.inputs?.[0];
  ok(plan?.success === true && plan.kind === 'chess' && plan.entry === 'payout' && plan.keyless === true &&
    plan.signed === false && plan.submit === false && plan.broadcast === false && plan.tx_version === 1 &&
    plan.lock_time === 0 && !plan.payload_hex && plan.inputs?.length === 1 &&
    input?.previous_outpoint?.transaction_id === c.tx_id && input.previous_outpoint.index === c.index &&
    !invalidatedCoin(input) && !pendingCoin(input) && !invalidatedCoin(input.utxo) && !pendingCoin(input.utxo) &&
    (!Object.hasOwn(input,'covenant_id') || input.covenant_id === row.covenant_id) &&
    input.value_sompi === c.value_sompi && input.redeem_hex === c.redeem_hex && input.sequence === 0 &&
    input.compute_budget > 0 && Number.isInteger(input.compute_budget) && input.compute_budget <= 20 &&
    input.sig_slots?.length === 0 && input.witness_hex === witness && input.signature_script_hex === witness + pushed(c.redeem_hex));
  const game = BigInt(c.value_sompi);
  const product = game * BigInt(f.fee_bps);
  ok(product <= 0x7fffffffffffffffn);
  const retained = product / 10000n;
  const wallet = retained === 0n;
  const vault = !wallet && !!family.fee?.listing;
  const cost = wallet ? 0n : BigInt(PAYOUT_FEE);
  const payout = plan.payout;
  ok(plan.fee_to_vault === vault && plan.funding_input_needed === wallet &&
    payout?.game_value_sompi === c.value_sompi && payout.fee_bps === f.fee_bps &&
    payout.result === result && payout.fee_kept_sompi === Number(retained) && payout.network_fee_sompi === Number(cost));
  const expected = [];
  if (wallet || vault) ok(plan.successor === null);
  if (!wallet) {
    if (vault) {
      ok(key(f.owner_pk));
      expected.push({ value:retained, script:'aa20'+f.owner_pk+'87' });
    } else {
      const paid = {...state,status:f.status+3};
      const next = redeem(paid);
      ok(plan.successor?.member === 'router' && Object.keys(paid).every(k => plan.successor.state?.[k] === paid[k]));
      expected.push({ value:retained, script:lock(next), redeem:next });
    }
  }
  const white = game/2n - retained/2n - cost/2n;
  const net = game - retained - cost;
  const awards = result === 'draw' ? [['white',white],['black',net-white]] : [[result,net]];
  ok(Array.isArray(payout.paid) && awards.length === payout.paid.length);
  for (const [i,[side,value]] of awards.entries()) {
    const pk = f[side+'_player'], data = payout.paid[i];
    ok(data?.to === side && data.pk === pk && data.sompi === Number(value));
    expected.push({value,script:p2pkScript(pk)});
  }
  ok(Array.isArray(plan.outputs) && plan.outputs.length === expected.length);
  expected.forEach(({value,script,redeem},i) => {
    const out = plan.outputs[i];
    ok(value > 0n && out?.value_sompi === Number(value) && out.script_public_key_hex === script);
    if (redeem) ok(out.redeem_hex === redeem && out.address === address(redeem) &&
      out.covenant?.authorizing_input === 0 && out.covenant.covenant_id === row.covenant_id);
    else ok(out.covenant == null && !out.redeem_hex);
  });
  const fee = wallet ? estimateSpendFee(plan,{extraInputs:1}) : PAYOUT_FEE;
  if (!wallet) {
    ok(relayMass(plan) * FEE_SOMPI_PER_GRAM <= fee);
    const mass = storageMass([{value:game,scriptHex:lock(c.redeem_hex),covenant:true}],
      expected.map(o=>({value:o.value,scriptHex:o.script,covenant:!!o.redeem})));
    if (mass > MAX_STORAGE_MASS) throw new Error('These outputs exceed the network storage limit. Review the existing game in Recover.');
  }
  return { fee, wallet, vault, awards:payout.paid, retained:Number(retained), result };
}
