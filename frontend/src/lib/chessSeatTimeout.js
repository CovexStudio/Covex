// Only the seat-table router's permissionless timeout is self funded.
// Rebuild its entire witness, input and successor from the existing game.
// No wallet input, signature slot, change output, payout or user script.
import { bytesToHex, encodeState, hexToBytes, p2shSpkHex, push } from './platform/codec.js';
import { ADDRESS_VERSION, encodeKaspaAddress, schnorrXonlyHexFromAddress } from './multiparty/kaspaAddress.js';
import { invalidatedCoin, pendingCoin } from './redeemer/coinStatus.js';
import { submitCovenantSpend } from './submitCovenantSpend.js';

export const SEAT_TIMEOUT_FEE = 4_000_000; // chess_moves.rs TIMEOUT_FEE
export const ROUTER_FIELDS = [
  ['mux_template',32], ['route_templates',256], ['white_player',32], ['black_player',32], ['board',64],
  ['turn'], ['status'], ['deposit'], ['castle_rights',4], ['en_passant_idx'], ['pending_src_idx'],
  ['pending_dst_idx'], ['pending_promo'], ['recent_castle'], ['draw_state'], ['white_left'], ['black_left'],
  ['last_move_daa'], ['ply'], ['fee_bps'], ['owner_pk',32],
];
const fields = ROUTER_FIELDS;
const hex = (h, bytes) => typeof h === 'string' && h.length === 2 * bytes && /^[0-9a-f]+$/.test(h);
const id = h => hex(h,32) && h !== '0'.repeat(64);
const positive = n => Number.isSafeInteger(n) && n > 0;
const pushed = h => bytesToHex(push(hexToBytes(h)));
const address = lock => encodeKaspaAddress(hexToBytes(lock.slice(4,68)), { version:ADDRESS_VERSION.SCRIPT_HASH });
function requireMatch(ok, reason = 'The timeout does not match the game coin. Refresh the board and review it again.') {
  if (!ok) throw new Error(reason);
}

function checkFamily(row, info) {
  const { family, table } = info || {};
  const m = family?.mux, f = row?.state?.fields;
  const entry = m?.entries?.timeout;
  requireMatch(info?.success === true && id(row?.template_hash) && table?.template_hash === row.template_hash &&
    family?.template_hash === row.template_hash && family.open?.contract === 'ChessOpen' &&
    family.open.template_hash === row.template_hash && family.open.state_len === 183 &&
    family.seat?.forfeit_after_daa === family.clock_initial && [6000,18000].includes(family.clock_initial) &&
    table.clock_initial_daa === family.clock_initial && table.listed === family.listed &&
    m?.contract === 'ChessMux' && m.state_len === 587 && id(m.template_hash) && m.template_hash === table.mux_template &&
    hex(m.prefix_hex,1) && hex(m.suffix_hex, family.listed ? 1898 : 2734) && hex(family.route_templates_hex,256) &&
    Array.isArray(table.route_templates) && table.route_templates.length === 8 &&
    table.route_templates.every((r,i) => r?.template_hash === family.route_templates_hex.slice(i*64,i*64+64)) &&
    Array.isArray(m.state_fields) && m.state_fields.length === fields.length && fields.every(([name,len],i) => {
      const field = m.state_fields[i];
      return field?.name === name && field.type?.kind === (len ? 'fixed_bytes' : 'int') && field.type.len === len;
    }) && hex(entry?.dispatch_tag,4) && entry.params?.length === 2 &&
    ['mux_prefix','mux_suffix'].every((name,i) => entry.params[i]?.name === name && entry.params[i]?.type?.kind === 'bytes'),
  'This table has no supported seat-router timeout. Check its published rules.');
  const listing = table.fee?.listing;
  const ownerOk = family.listed === true
    ? listing?.vault_hash_hex === f?.owner_pk && family.fee?.listing?.vault_hash_hex === f?.owner_pk &&
      listing?.fee_bps === f?.fee_bps && family.fee.listing.fee_bps === f.fee_bps
    : family.listed === false && !listing && !family.fee?.listing && row.opener_pk === f?.owner_pk;
  requireMatch(id(f?.owner_pk) && ownerOk && Number.isInteger(f.fee_bps) && f.fee_bps >= 100 && f.fee_bps <= 200,
    'The event fee owner or rate cannot be matched to this table. No timeout can be sent.');
  return m;
}

// This pure check is also used during observer-only recovery of a spent parent.
export function seatTimeoutPlan(row, plan, info) {
  const m = checkFamily(row, info);
  const c = row.current_coin, f = row.state.fields, cid = row.covenant_id;
  const input = plan?.inputs?.[0], out = plan?.outputs?.[0];
  const sequence = f.turn === 0 ? f.white_left : f.black_left;
  const status = f.draw_state === 1 ? 3 : f.turn === 0 ? 2 : 1;
  const result = ['','white','black','draw'][status];
  requireMatch(row.status === 'live' && row.state.member === 'router' && row.state.selector === 8 &&
    id(row.genesis_tx_id) && id(cid) && id(c?.tx_id) && c.index === 0 &&
    f.status === 0 && [0,1].includes(f.turn) && [1,2,3,4,5].includes(f.draw_state) &&
    id(f.white_player) && id(f.black_player) && f.white_player !== f.black_player &&
    row.white_pk === f.white_player && row.black_pk === f.black_player &&
    [f.white_player,f.black_player].includes(row.opener_pk) && row.ply === f.ply &&
    positive(f.white_left) && positive(f.black_left) && Math.max(f.white_left,f.black_left) <= info.family.clock_initial &&
    positive(f.last_move_daa) && row.deposit_sompi === f.deposit && Number.isSafeInteger(f.deposit) &&
    f.deposit >= 70_000_000 && f.deposit <= 100_000_000_000_000 && positive(c.value_sompi) &&
    c.value_sompi <= 2*f.deposit && c.value_sompi >= 2*f.deposit - 5_000_000);
  const current = { ...f, mux_template:m.template_hash, route_templates:info.family.route_templates_hex };
  const expected = { ...current, status, en_passant_idx:-1, pending_src_idx:-1, pending_dst_idx:-1,
    pending_promo:0, recent_castle:0, draw_state:3 };
  requireMatch(plan?.success === true && plan.entry === 'timeout' && plan.kind === 'chess' && plan.keyless === true &&
    (!Object.hasOwn(plan,'network') || plan.network === 'mainnet') &&
    plan.tx_version === 1 && plan.lock_time === 0 && plan.signed === false && plan.broadcast === false && plan.submit === false &&
    plan.funding_input_needed === false && plan.funding_input_compute_budget === null && plan.fee_input === null &&
    plan.next === null && !plan.payload_hex && plan.network_fee_sompi === SEAT_TIMEOUT_FEE &&
    Array.isArray(plan.inputs) && plan.inputs.length === 1 && Array.isArray(plan.outputs) && plan.outputs.length === 1 &&
    plan.timeout?.from_member === 'router' && plan.timeout.mover === (f.turn ? 'black' : 'white') &&
    plan.timeout.result === result && plan.timeout.mover_left_daa === sequence && plan.successor?.member === 'router' &&
    fields.every(([k,len]) => (len ? hex(current[k],len) : Number.isSafeInteger(current[k])) &&
      plan.successor.state?.[k] === expected[k]));
  const redeem = state => m.prefix_hex + bytesToHex(encodeState(m.state_fields,state)) + m.suffix_hex;
  const next = redeem(expected);
  const lock = p2shSpkHex(hexToBytes(next));
  const witness = pushed(m.prefix_hex) + pushed(m.suffix_hex) + pushed(m.entries.timeout.dispatch_tag);
  const value = c.value_sompi - SEAT_TIMEOUT_FEE;
  requireMatch(c.redeem_hex === redeem(current) && c.address === address(p2shSpkHex(hexToBytes(c.redeem_hex))) &&
    input?.previous_outpoint?.transaction_id === c.tx_id && input.previous_outpoint.index === c.index &&
    !invalidatedCoin(input) && !pendingCoin(input) && !invalidatedCoin(input.utxo) && !pendingCoin(input.utxo) &&
    (!Object.hasOwn(input,'covenant_id') || input.covenant_id === cid) &&
    input.value_sompi === c.value_sompi && input.redeem_hex === c.redeem_hex && input.sequence === sequence &&
    input.compute_budget === 20 && Array.isArray(input.sig_slots) && !input.sig_slots.length &&
    input.witness_hex === witness && input.signature_script_hex === witness + pushed(c.redeem_hex) &&
    out?.value_sompi === value && out.redeem_hex === next && out.script_public_key_hex === lock &&
    out.address === address(lock) && out.covenant?.authorizing_input === 0 && out.covenant.covenant_id === cid);
  return {
    result, output:out, sequence, check:{
      network:'mainnet', check_only:true,
      transaction:{
        version:1, lockTime:0, subnetworkId:'00'.repeat(20), payload:'',
        inputs:[{previousOutpoint:{transactionId:c.tx_id,index:0}, signatureScript:input.signature_script_hex,
          sequence, sigOpCount:0, computeBudget:20}],
        outputs:[{amount:String(value), scriptPublicKey:{version:0,scriptPublicKey:lock},
          covenant:{authorizingInput:0,covenantId:cid}}],
      },
    },
  };
}

function account(wallet) {
  requireMatch(wallet?.network === 'mainnet' && wallet.appNetwork === 'mainnet' && !wallet.networkMismatch &&
    wallet.address?.startsWith('kaspa:') && id(wallet.xonly) &&
    schnorrXonlyHexFromAddress(wallet.address) === wallet.xonly, 'Connect a Kaspa mainnet account before reviewing the timeout.');
  return [wallet.activeWalletId,wallet.address].join('|');
}

// The runner still owns identity, cancellation, expiry, send and receipt handling.
// This gate can request only check_only replay. It never submits a transaction.
export async function reviewSeatTimeout({row, plan, info, proof, signal, wallet, read, consent, fetchImpl, now = Date.now}) {
  const owner = account(wallet());
  const preview = seatTimeoutPlan(row,plan,info);
  const deadline = now() + 90_000;
  function active() {
    signal.throwIfAborted();
    requireMatch(now() < deadline && owner === account(wallet()) && !globalThis.document?.hidden,
      'Timeout review expired or the account changed. Refresh and review again.');
  }
  async function checkLive() {
    active();
    const [live] = await Promise.all([read(),proof.recheck()]);
    active();
    requireMatch(row.current_coin.unspent === true && !invalidatedCoin(row.current_coin) && !pendingCoin(row.current_coin) &&
      live.row?.current_coin?.unspent === true && !invalidatedCoin(live.row.current_coin) && !pendingCoin(live.row.current_coin) &&
      live.row.genesis_tx_id === row.genesis_tx_id &&
      live.row.template_hash === row.template_hash && live.row.covenant_id === row.covenant_id &&
      live.row.current_coin.tx_id === row.current_coin.tx_id && live.row.current_coin.index === row.current_coin.index &&
      live.row.current_coin.redeem_hex === row.current_coin.redeem_hex &&
      live.row.current_coin.value_sompi === row.current_coin.value_sompi);
    const updated = seatTimeoutPlan(live.row,plan,info);
    requireMatch(JSON.stringify(updated.check) === JSON.stringify(preview.check));
    requireMatch(positive(live.daa) && positive(proof.score) && live.daa - proof.score >= preview.sequence,
      'The game coin is too young for a timeout. Wait for the block score to reach the required age.');
    return live.daa;
  }
  const daa = await checkLive();
  const reply = await submitCovenantSpend(preview.check, {signal,fetchImpl});
  active();
  const {result, output, sequence} = preview;
  const approved = await consent({result, output, sequence, row, daa, block:proof.score, address:wallet().address},signal);
  requireMatch(approved === true, 'Timeout cancelled. Nothing was sent.');
  await checkLive();
  return { ...preview, reply:{ok:true,body:reply}, active };
}
