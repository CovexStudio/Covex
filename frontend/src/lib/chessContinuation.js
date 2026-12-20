// A local receipt can only resume the table observer. It never authorizes
// a spend or supplies a coin. The node supplies the ID, amount and DAA.
import { invalidatedCoin, pendingCoin } from './redeemer/coinStatus.js';
import { p2shLockHex } from './kaspaScript.js';
import { ADDRESS_VERSION, encodeKaspaAddress } from './multiparty/kaspaAddress.js';
import { seatTimeoutPlan, SEAT_TIMEOUT_FEE } from './chessSeatTimeout.js';
import { coinBody } from './chessTable.js';

const HEX32 = /^[a-f0-9]{64}$/;
const HEX_LOCK = /^aa20[a-f0-9]{64}87$/;
// Match chess_tables.rs list_games and observe (three times SEAT_FEE_CAP).
const V5_MAX_SLACK = 3 * 5_000_000;
const TTL = 10 * 60 * 1000;
const validId = id => typeof id === 'string' && HEX32.test(id);
const indexOf = n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;
const integer = n => (typeof n === 'number' || typeof n === 'string') && /^[1-9]\d*$/.test(String(n)) && Number.isSafeInteger(Number(n));
const invalid = row => invalidatedCoin(row) || pendingCoin(row);
const wait = () => new Error('Wait for the node to index the game coin, covenant ID and block DAA. No move can spend it yet.');
const changed = () => new Error('The game coin changed or its proof does not match. Refresh the board before continuing.');
function addressOk(address, script) {
  if (typeof script !== 'string' || !HEX_LOCK.test(script)) return false;
  const bytes = Uint8Array.from(script.slice(4, 68).match(/../g), b => Number.parseInt(b, 16));
  return address === encodeKaspaAddress(bytes, { version: ADDRESS_VERSION.SCRIPT_HASH });
}
function lock(hex) {
  if (typeof hex !== 'string' || hex.length > 20000 || !/^(?:[0-9a-f]{2})+$/.test(hex)) throw changed();
  return p2shLockHex(Uint8Array.from(hex.match(/../g), b => Number.parseInt(b, 16)));
}

export function checkedChessDaa(rows, row) {
  const c = row?.current_coin;
  if (!c || !validId(c.tx_id) || !indexOf(c.index) || !validId(row.covenant_id) ||
      !addressOk(c.address, lock(c.redeem_hex)) || !integer(c.value_sompi) || invalid(c)) throw changed();
  const matches = Array.isArray(rows) ? rows.filter(r =>
    r?.outpoint?.transactionId === c.tx_id && r?.outpoint?.index === c.index) : [];
  if (!matches.length) throw wait();
  const item = matches[0], e = item?.utxoEntry;
  if (matches.length !== 1 || invalidatedCoin(item) || invalidatedCoin(e)) throw changed();
  if (pendingCoin(item) || pendingCoin(e)) throw wait();
  if (!e?.covenantId || !integer(e.blockDaaScore)) throw wait();
  if (item.address !== c.address || e.isCoinbase !== false || e.covenantId !== row.covenant_id ||
      !integer(e.amount) || String(e.amount) !== String(c.value_sompi) || e.scriptPublicKey?.version !== 0 ||
      e.scriptPublicKey?.scriptPublicKey !== lock(c.redeem_hex)) throw changed();
  return Number(e.blockDaaScore);
}

// Keep the DAA used to construct the review tied to the same outpoint
// through the wallet round trip. A reorganized coin can reappear with a
// different age even when its script, ID and amount are unchanged.
export async function chessCoinProof(row, utxos) {
  const read = async () => checkedChessDaa(await utxos(row.current_coin.address), row);
  const score = await read();
  return { score, recheck: async () => {
    if (await read() !== score) throw new Error('The game coin changed blocks. Refresh the board and review the move again.');
  } };
}

export function checkedClock(now, coinDaa) {
  if (!integer(now) || !integer(coinDaa) || Number(now) < Number(coinDaa)) {
    throw new Error('The node clock has not caught up with this game coin. Refresh to read the current DAA.');
  }
  return Number(now);
}

// Both the router and a piece worker spend exactly one game coin and
// preserve its entire value. Wallet fee inputs are added separately.
export function checkMovePlan(row, plan, step, body) {
  const c = row?.current_coin, input = plan?.inputs?.[0], output = plan?.outputs?.[0];
  const origin = input?.previous_outpoint;
  if (step === 'timeout' && plan?.entry === step && plan.keyless === true && plan.funding_input_needed === false) {
    throw new Error('This timeout takes its fee from the game coin. This wallet flow only supports a separately reviewed fee input. Nothing was sent.');
  }
  if (!['route','apply','timeout'].includes(step) || plan?.entry !== step || plan?.kind !== 'chess' ||
      plan.success !== true || plan.signed !== false || plan.submit !== false || plan.broadcast !== false ||
      !Array.isArray(input?.sig_slots) || input.sig_slots.length !== (step === 'route' ? 1 : 0) ||
      plan.tx_version !== 1 || plan.inputs?.length !== 1 || plan.outputs?.length !== 1 ||
      !validId(row?.covenant_id) || !validId(c?.tx_id) || !indexOf(c.index) ||
      invalid(input) || invalid(input?.utxo) || origin?.transaction_id !== c.tx_id || origin.index !== c.index || input.redeem_hex !== c.redeem_hex ||
      (input.covenant_id != null && input.covenant_id !== row.covenant_id) ||
      !integer(c.value_sompi) || !integer(input.value_sompi) || !integer(output?.value_sompi) ||
      String(input.value_sompi) !== String(c.value_sompi) || String(output.value_sompi) !== String(c.value_sompi) ||
      output.covenant?.authorizing_input !== 0 || output.covenant.covenant_id !== row.covenant_id ||
      !addressOk(output.address, output.script_public_key_hex) || output.script_public_key_hex !== lock(output.redeem_hex)) throw changed();
  if (step === 'route') {
    const now = checkedClock(body?.now_daa, body?.coin_daa);
    const previous = row.state?.fields?.last_move_daa ?? row.last_move_daa;
    if (!Number.isSafeInteger(previous) || previous < 0 || previous > now) throw changed();
    const elapsed = Math.min(now - previous, now - Number(body.coin_daa));
    if (elapsed !== plan.clock?.elapsed_daa || elapsed !== input.sequence ||
        previous + elapsed !== plan.clock.last_move_daa || plan.clock.last_move_daa !== plan.lock_time) throw changed();
  }
  return output;
}

// Only bounded public coordinates, clocks, amounts, transaction IDs and the expected
// lock survive a reload. Never serialize a plan, board, redeem or witness.
function publicMove(step, params) {
  if (step === 'apply' || step === 'timeout') return {};
  if (step !== 'route' || !params) throw changed();
  const { action, promo, from, to, coin_daa, now_daa } = params;
  checkedClock(now_daa, coin_daa);
  if (![0,1,3,4].includes(action) || ![0,2,3,4,5].includes(promo)) throw changed();
  const meta = { action, promo, coin_daa: Number(coin_daa), now_daa: Number(now_daa) };
  if (action === 3 || action === 4) return meta;
  const square = pair => Array.isArray(pair) && pair.length === 2 &&
    pair.every(n => Number.isInteger(n) && n >= 0 && n < 8);
  if (!square(from) || !square(to)) throw changed();
  return { ...meta, from: [...from], to: [...to] };
}

export function createMoveJournal(hash, game, { storage, now = Date.now } = {}) {
  const key = 'covex.chess.mainnet.move.v1.' + hash + '.' + game;
  let memory;
  if (storage === undefined) {
    try { storage = globalThis.sessionStorage; } catch { /* use memory */ }
  }
  function read() {
    try {
      const entry = memory || JSON.parse(storage?.getItem(key) || 'null');
      if (!entry || !validId(hash) || !validId(game) || !validId(entry.id) ||
          !validId(entry.parent) || !indexOf(entry.index) || !validId(entry.cid) ||
          typeof entry.lock !== 'string' || !HEX_LOCK.test(entry.lock) || !integer(entry.until) || entry.until <= now() || entry.until > now()+TTL) return null;
      const { id, parent, index, cid, step, lock, until, amount, selfFunded } = entry;
      if (amount !== undefined && !integer(amount)) return null;
      if (selfFunded !== undefined && (selfFunded !== true || step !== 'timeout' || !integer(amount))) return null;
      return { id, parent, index, cid, step, lock, until, amount, selfFunded, move: publicMove(step, entry.move) };
    } catch { return null; }
  }
  function remember(row, plan, body, id, seatInfo) {
    const step = plan?.entry;
    const target = seatInfo ? seatTimeoutPlan(row,plan,seatInfo).output : checkMovePlan(row,plan,step,body);
    if (!validId(hash) || !validId(game) || !validId(id) ||
        game !== row.genesis_tx_id || hash !== row.template_hash) throw changed();
    memory = { id, parent: row.current_coin.tx_id, index: row.current_coin.index,
      ...(seatInfo ? {selfFunded:true} : {}),
      cid: row.covenant_id, step, amount: String(target.value_sompi), lock: target.script_public_key_hex,
      until: now()+TTL, move: publicMove(step, body) };
    try { storage?.setItem(key, JSON.stringify(memory)); } catch { /* tab-only fallback */ }
    return read();
  }
  function forget(id) {
    if (memory?.id === id) memory = null;
    try {
      if (JSON.parse(storage?.getItem(key) || 'null')?.id === id) storage.removeItem(key);
    } catch { /* unavailable */ }
  }
  function matchesParent(row, entry) {
    return !!entry && hash === row?.template_hash && game === row?.genesis_tx_id &&
      entry.parent === row.current_coin?.tx_id && entry.index === row.current_coin.index && entry.cid === row.covenant_id;
  }
  // Save the locally computed ID before invoking the already approved send.
  // A suspended page can miss the response. A receipt is never an acceptance.
  async function submit(row, plan, body, id, send, seatInfo) {
    if (read()) throw new Error('Check the previous move before submitting another one.');
    remember(row, plan, body, id, seatInfo);
    try {
      return await send();
    } catch (error) {
      // A reservation collision can refer to an entirely different transaction.
      if (!error?.outcomeUnknown || error.txid !== id) forget(id);
      throw error;
    }
  }
  function progress(row, entry) {
    if (!entry || hash !== row?.template_hash || game !== row.genesis_tx_id ||
        row.covenant_id !== entry.cid) return 'waiting';
    if (matchesParent(row, entry)) return 'parent';
    const c = row.current_coin;
    if (c?.unspent !== true || invalid(c) || !validId(c.tx_id) || !indexOf(c.index)) return 'waiting';
    if (c.tx_id !== entry.id) return 'different';
    try {
      if (c.index === 0 && integer(c.value_sompi) && (entry.amount === undefined ||
          String(c.value_sompi) === String(entry.amount)) && addressOk(c.address, entry.lock) &&
          lock(c.redeem_hex) === entry.lock) return 'indexed';
    } catch { /* malformed index response */ }
    return 'waiting';
  }
  async function recover(row, { prepare, utxos, observe, readTable, retainUntilIndexed = false }) {
    const entry = read();
    if (!matchesParent(row, entry) || !integer(row.current_coin.value_sompi) ||
        !addressOk(row.current_coin.address, lock(row.current_coin.redeem_hex))) throw changed();
    // Once the parent disappears the index can only estimate twice the
    // deposit. V5 reveal fees make that too high. Rebuild the unsigned plan
    // with the observed amount, then require an exact live successor below.
    const c = row.current_coin;
    const value = Number(entry.amount ?? c.value_sompi) + (entry.selfFunded ? SEAT_TIMEOUT_FEE : 0);
    const difference = Number(c.value_sompi) - value;
    if (difference && (c.unspent !== false || !integer(row.deposit_sompi) ||
        Number(row.deposit_sompi) * 2 !== Number(c.value_sompi) ||
        difference < 0 || difference > V5_MAX_SLACK)) throw changed();
    const source = { ...row, current_coin: { ...c, value_sompi: value } };
    const body = { ...coinBody(source), ...entry.move };
    const plan = await prepare(entry.step, body);
    const target = entry.selfFunded
      ? seatTimeoutPlan(source,plan,await readTable()).output
      : checkMovePlan(source,plan,entry.step,body);
    if (target.script_public_key_hex !== entry.lock) throw changed();
    const rows = await utxos(target.address);
    const successor = { tx_id: entry.id, index: 0, address: target.address,
      value_sompi: target.value_sompi, redeem_hex: target.redeem_hex };
    checkedChessDaa(rows, { covenant_id: entry.cid, current_coin: successor });
    if (read()?.id !== entry.id) throw changed();
    await observe({ tx_id: entry.id, index: 0, redeem_hex: target.redeem_hex });
    if (!retainUntilIndexed) forget(entry.id);
  }
  return { read, accepted: remember, submit, progress, matchesParent, forget, recover };
}
