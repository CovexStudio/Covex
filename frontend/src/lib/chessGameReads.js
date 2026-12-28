// Public chess index reads and observer retries. The caller owns consent and dispatch.
import { requestJson } from './submitCovenantSpend.js';
import { isNodeBusy, NODE_CATCHING_UP, pacedFetch } from './edgeReadPace.js';
import { safeUint } from './exactUint.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A missing coin is not proof of payout. A history match identifies a
// spending transaction only, without confirming the distribution or finality.
export function findSpendingTx(txs, coin) {
  const id = String(coin?.tx_id || '').toLowerCase();
  const idx = coin?.index;
  if (!id || !Number.isInteger(idx) || idx < 0 || idx > 0xffffffff) return '';
  const matches = (Array.isArray(txs) ? txs : []).filter(t => Array.isArray(t?.inputs) && t.inputs.some(i =>
    String(i?.previous_outpoint_hash || '').toLowerCase() === id &&
    (i?.previous_outpoint_index === idx || i?.previous_outpoint_index === String(idx))));
  return matches.length === 1 ? String(matches[0].transaction_id || '') : '';
}

/**
 * After an open is sent: wait until the node shows the new game coin, then register the game.
 * A 409 "coin is not unspent" only means the node has not seen the coin yet, so it is retried;
 * a 409 "already" means it is registered. Returns true once registered.
 */
export async function registerOpenedGame({ post, get, hash, txid, redeemHex, coinAddress = '', pause = sleep, seenTries = 20, tries = 20 }) {
  const id = String(txid || '').toLowerCase();
  if (coinAddress) {
    for (let i = 0; i < seenTries; i += 1) {
      const rows = await get(`/address/${encodeURIComponent(coinAddress)}/utxos`).catch(() => []);
      if ((rows || []).some((r) => String(r?.outpoint?.transactionId || '').toLowerCase() === id)) break;
      await pause(1500);
    }
  }
  for (let i = 0; i < tries; i += 1) {
    const reg = await post(`/chess/table/${hash}/games`, { genesis_tx_id: txid, outpoint_index: 0, redeem_hex: redeemHex });
    const err = String(reg?.body?.error || '');
    if (reg?.ok || (reg?.status === 409 && /already/i.test(err))) return true;
    const retry = !reg || reg.status === 409 || reg.status === 404 || reg.status === 429 || reg.status >= 500;
    if (!retry) return false;
    await pause(2500);
  }
  return false;
}

export async function getJson(path, signal) {
  const { ok, body, status } = await requestJson(path, { cache: 'no-store', headers: { accept: 'application/json' } },
    { signal, timeoutMs: 12000, fetchImpl: pacedFetch });
  if (!ok) throw new Error(body?.error || (isNodeBusy(status) ? NODE_CATCHING_UP : 'The index did not answer.'));
  return body;
}

// The backend caps a page at 50. Scan the index without an RPC per game,
// then ask for the exact current coin using the row's exclusive cursor.
export async function chessGameRow(hash, gtx, get = getJson, knownCursor = null) {
  const base = `/chess/table/${hash}/games`;
  const validCursor = n => Number.isSafeInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER;
  const unavailable = () => new Error('The game index could not confirm the current game. Refresh the board to try again.');
  const read = async (path, limit) => {
    const page = await get(path);
    if (page?.success === false || !Array.isArray(page?.games) || page.games.length > limit ||
        page.games.some(g => !g?.genesis_tx_id || !validCursor(g.cursor))) throw unavailable();
    return page;
  };
  const live = async cursor => {
    const page = await read(`${base}?limit=1&cursor=${cursor + 1}`, 1);
    const first = page.games[0];
    if (first?.genesis_tx_id !== gtx || first.cursor !== cursor) return null;
    // A scan only identifies a row. A live response also needs a real
    // outpoint and an explicit observation (null means no chain read).
    const coin = first.current_coin;
    if (!['waiting', 'opening_spent', 'seated', 'live', 'ended', 'active'].includes(first.status) ||
        !coin || typeof coin.tx_id !== 'string' || !/^[0-9a-f]{64}$/i.test(coin.tx_id) ||
        !Number.isInteger(coin.index) || coin.index < 0 || coin.index > 0xffffffff ||
        ![null, true, false].includes(coin.unspent) ||
        (coin.unspent === true && !safeUint(coin.value_sompi))) throw unavailable();
    return first;
  };
  if (validCursor(knownCursor)) {
    const existing = await live(knownCursor);
    if (existing) return existing;
  }
  let cursor = null;
  for (let page = 0; page < 50; page++) {
    const result = await read(`${base}?limit=50&live_check=false${cursor ? '&cursor=' + cursor : ''}`, 50);
    const row = result.games.find(g => g.genesis_tx_id === gtx);
    if (row) {
      const current = await live(row.cursor);
      if (!current) throw unavailable();
      return current;
    }
    if (result.next_cursor == null) {
      if (knownCursor != null) throw unavailable();
      return null;
    }
    if (!validCursor(result.next_cursor) || !result.next_cursor || (cursor && result.next_cursor >= cursor)) break;
    cursor = result.next_cursor;
  }
  throw new Error('This game is outside the current index window. Refresh the table to check its state.');
}

/** Record the next coin of a game once the node shows it (a few retries while it confirms). */
export async function observeCoin(hash, gtx, { tx_id, index = 0, redeem_hex, outpoint_index = 0 },
  { tries = 7, waitMs = 2000, signal, fetchImpl } = {}) {
  const deadline = Date.now() + 22000;
  for (let i = 0; i < tries && Date.now() < deadline; i += 1) {
    const reply = await requestJson(`/chess/table/${hash}/games/${gtx}/observe`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tx_id, index, redeem_hex, outpoint_index }),
    }, { signal, fetchImpl, timeoutMs: Math.max(1, Math.min(5000, deadline - Date.now())) });
    if (reply.ok && reply.body?.success === true && reply.body.recorded === true) return reply;
    if (reply.status < 500 && ![404, 409, 429].includes(reply.status)) break;
    if (i + 1 < tries && Date.now() + waitMs < deadline) await sleep(waitMs);
    else break;
  }
  throw new Error('The chess index could not record the next coin. Check the transaction before trying again.');
}
