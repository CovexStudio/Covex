// Independent review of archived unsigned plans. Never imported by the website.
// The public built-in deposit route is retired, including for phase-zero coins.
import { safeUint, uint64 } from '../../../lib/exactUint.js';
import { claimPoint } from '../../../lib/claim/claimOutput.js';
import { blake2b32, bytesToHex, encodeState, hexToBytes, p2shSpkHex } from '../../../lib/platform/codec.js';
import { MAX_BUY, RECEIPT_SOMPI, raffleFacts, ticketOf, sameTerms, receiptTemplate } from '../raffleMath.js';

const BUY_FEE_SOMPI = 3500000;
const MAX_TICKETS = 100000000;
const HEX32 = /^[a-f0-9]{64}$/;
const HEX_BYTES = /^(?:[a-f0-9]{2})+$/;
const within = (value, min, max) => {
  const n = safeUint(value);
  return n !== null && n >= min && n <= max ? n : null;
};

// Keep the input literal until validation. An empty field or decimal must
// never silently become an order for a different number of tickets.
export function ticketQuote(row, input, daa) {
  const f = raffleFacts(row);
  const count = within(input, 1, MAX_BUY);
  if (!count) return {invalid:true, error:'Enter a whole number from 1 to 10,000.'};
  if (f.phase !== 0 || f.prize === null || f.receipts === null || f.receipts > f.tickets ||
      f.tickets > f.receipts * MAX_BUY || !sameTerms(row.state, f) ||
      (row.network != null && row.network !== 'mainnet') || typeof row.covenant_id !== 'string' || !HEX32.test(row.covenant_id) ||
      typeof row.redeem_hex !== 'string' || !HEX_BYTES.test(row.redeem_hex)) return {error:'Ticket terms unavailable. Refresh before continuing.'};
  if (f.tickets + count > MAX_TICKETS) return {error:'This quantity exceeds the event ticket limit.'};
  if (!f.closeDaa || !safeUint(daa)) return {error:'Waiting for the current network score.'};
  if (safeUint(daa) >= f.closeDaa) return {error:'Ticket sales have closed.'};
  const coin = row.current_coin;
  const point = claimPoint(coin);
  if (!point || coin.unspent !== true || coin.unspent_from || !f.value || f.value < f.money ||
      (coin.network != null && coin.network !== 'mainnet') ||
      (coin.redeem_hex != null && coin.redeem_hex !== row.redeem_hex) ||
      (coin.covenant_id != null && coin.covenant_id !== row.covenant_id)) {
    return {error:'Current balance unavailable. Refresh before continuing.'};
  }
  const cost = BigInt(count) * BigInt(f.ticket);
  const total = cost + BigInt(RECEIPT_SOMPI + BUY_FEE_SOMPI);
  const successor = f.value + cost;
  if (safeUint(total) === null || safeUint(successor) === null) {
    return {error:'This amount exceeds the exact payment range.'};
  }
  return {count, cost, total, successor, point, value:f.value};
}

const baseFields = 'receipt_template phase tickets receipts prop_ts round_hash entropy win';
const v9Fields = 'oracle_pk ticket_units close_at attest_at finalize_at reveal_at refund_at resolve_from resolve_span event_fee_bps owner commit_hash fee_vault';
const byteFields = new Set('receipt_template round_hash entropy oracle_pk owner commit_hash fee_vault'.split(' '));

function validTransition(row, quote, plan, owner, salt) {
  try {
    const current = row.state;
    const names = (baseFields + ('ticket_units' in current ? ' ' + v9Fields : '')).split(' ');
    const fields = names.map(name => ({name,type:byteFields.has(name) ? {kind:'bytes',len:32} : {kind:'int'}}));
    const encode = state => bytesToHex(encodeState(fields,state));
    const matches = (state,expected) => Object.keys(state).length === names.length &&
      names.every(name => Object.hasOwn(state,name) && state[name] === expected[name]);
    const entropy = bytesToHex(blake2b32(hexToBytes(current.entropy + salt + owner)));
    const expected = {...current, tickets: current.tickets + quote.count, receipts: current.receipts + 1, entropy};
    const before = encode(current);
    const after = encode(expected);
    const suffix = row.redeem_hex.slice(2 + before.length);
    return HEX32.test(salt) && suffix.length > 0 && matches(plan.current_state,current) &&
      matches(plan.successor.state,expected) && row.redeem_hex === '6b' + before + suffix &&
      plan.successor.redeem_hex === '6b' + after + suffix && plan.payload_hex === '6376780100' + after &&
      receiptTemplate(plan.receipt.redeem_hex) === current.receipt_template;
  } catch { return false; }
}

/** Reconcile both bound outputs and the assigned range before a wallet request. */
export function checkTicketPlan(row, quote, plan, owner, salt) {
  const f = raffleFacts(row);
  const input = plan?.inputs?.[0];
  const [next, stub] = Array.isArray(plan?.outputs) ? plan.outputs : [];
  const saved = ticketOf(stub);
  const locked = output => output?.covenant?.authorizing_input === 0 &&
    output.covenant.covenant_id === row.covenant_id && typeof output.redeem_hex === 'string' && HEX_BYTES.test(output.redeem_hex) &&
    output.script_public_key_hex === p2shSpkHex(hexToBytes(output.redeem_hex));
  const before = plan?.current_state;
  const after = plan?.successor?.state;
  if (!quote || quote.error || plan?.success !== true || plan.kind !== 'raffle' || plan.entry !== 'buy' ||
      plan.tx_version !== 1 || plan.signed !== false || plan.submit !== false || plan.broadcast !== false ||
      plan.funding_input_needed !== true || !Array.isArray(plan.inputs) || plan.inputs.length !== 1 ||
      input?.previous_outpoint?.transaction_id !== quote.point.tx_id || input.previous_outpoint.index !== quote.point.index ||
      (input.covenant_id != null && input.covenant_id !== row.covenant_id) ||
      !validTransition(row, quote, plan, owner, salt) || !Array.isArray(input.sig_slots) || input.sig_slots.length !== 0 ||
      !sameTerms(before, f) || !sameTerms(after, f) ||
      input.redeem_hex !== row.redeem_hex || uint64(input.value_sompi) !== quote.value ||
      safeUint(before?.phase) !== 0 || safeUint(before.tickets) !== f.tickets || safeUint(before.receipts) !== f.receipts ||
      !next || !stub || plan.outputs.length !== 2 || !locked(next) || !locked(stub) ||
      uint64(next.value_sompi) !== quote.successor || safeUint(stub.value_sompi) !== RECEIPT_SOMPI ||
      next.redeem_hex !== plan.successor?.redeem_hex || safeUint(after?.phase) !== 0 ||
      safeUint(after.tickets) !== f.tickets + quote.count || safeUint(after.receipts) !== f.receipts + 1 ||
      !saved || saved.owner !== owner || saved.first !== f.tickets || saved.count !== quote.count ||
      safeUint(plan.receipt?.side) !== f.tickets || plan.receipt.owner_pk !== owner || plan.receipt.redeem_hex !== stub.redeem_hex ||
      safeUint(plan.receipt.value_sompi) !== RECEIPT_SOMPI || safeUint(plan.receipt.amount) !== quote.count) {
    throw new Error('The ticket plan changed. Refresh and review the current terms before continuing.');
  }
}
